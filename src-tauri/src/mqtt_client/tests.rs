use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio::time::timeout;

#[derive(Clone)]
struct RecordedEvents {
    statuses: mpsc::UnboundedSender<MqttStatusPayload>,
    batches: mpsc::UnboundedSender<MessageBatch>,
}

impl MqttEvents for RecordedEvents {
    fn status(&self, status: &MqttStatusPayload) {
        self.statuses.send(status.clone()).unwrap();
    }

    fn messages(&self, batch: MessageBatch) {
        self.batches.send(batch).unwrap();
    }
}

fn test_config(port: u16) -> MqttConfig {
    serde_json::from_value(serde_json::json!({
        "host": "127.0.0.1",
        "port": port,
        "clientId": "1",
        "reconnectInitialMs": 100
    }))
    .unwrap()
}

async fn read_packet(stream: &mut TcpStream) -> (u8, Vec<u8>) {
    let header = stream.read_u8().await.unwrap();
    let size = stream.read_u8().await.unwrap();
    assert!(size < 128, "test packets use one length byte");
    let mut payload = vec![0; size as usize];
    stream.read_exact(&mut payload).await.unwrap();
    (header, payload)
}

async fn accept_connect(listener: &TcpListener) -> TcpStream {
    let (mut stream, _) = listener.accept().await.unwrap();
    let (header, _) = read_packet(&mut stream).await;
    assert_eq!(header, 0x10);
    stream
}

async fn await_status(
    statuses: &mut mpsc::UnboundedReceiver<MqttStatusPayload>,
    expected: &str,
) -> MqttStatusPayload {
    loop {
        let status = statuses.recv().await.unwrap();
        if status.status == expected {
            return status;
        }
    }
}

fn publish_request(session_id: u64, connection_revision: u64) -> MqttPublishArgs {
    MqttPublishArgs {
        topic: "test".into(),
        payload: vec![42],
        qos: Some(0),
        retain: None,
        session_id,
        connection_revision,
    }
}

#[tokio::test]
async fn retired_handshake_and_late_cleanup_cannot_touch_replacement_with_same_client_id() {
    timeout(Duration::from_secs(4), async {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let config = test_config(listener.local_addr().unwrap().port());
        let state = MqttState::default();
        let (status_tx, mut statuses) = mpsc::unbounded_channel();
        let (batch_tx, mut batches) = mpsc::unbounded_channel();
        let events = RecordedEvents {
            statuses: status_tx,
            batches: batch_tx,
        };

        let old = {
            let (state, events, config) = (state.clone(), events.clone(), config.clone());
            tokio::spawn(async move { state.connect(events, config).await })
        };
        let mut old_socket = accept_connect(&listener).await;
        let old_id = await_status(&mut statuses, "connecting").await.session_id;
        state.stop(&events, None, "disconnected").await;
        assert_eq!(old_socket.read(&mut [0]).await.unwrap(), 0);

        let replacement = {
            let (state, events) = (state.clone(), events.clone());
            tokio::spawn(async move { state.connect(events, config).await })
        };
        let mut socket = accept_connect(&listener).await;
        socket.write_all(&[0x20, 2, 0, 0]).await.unwrap();
        assert_eq!(replacement.await.unwrap(), Ok(true));
        let active = await_status(&mut statuses, "connected").await;
        assert_ne!(active.session_id, old_id);
        assert_eq!(active.client_id.as_deref(), Some("1"));

        // Resume the old error cleanup after the replacement is online, even
        // if the original command already completed during socket teardown.
        assert!(old.await.unwrap().is_err());
        state.stop(&events, Some(old_id), "error").await;
        {
            let mut connection = state.connection.lock().unwrap();
            assert!(!connection.set_session_status(&events, old_id, "error", 0, None));
            let mut stale = vec![MqttMessagePayload {
                topic: "test".into(),
                payload: vec![1],
            }];
            connection.emit_batch(&events, old_id, &mut stale);
            assert!(stale.is_empty());
            assert!(connection.owns_session(active.session_id));
            assert_eq!(connection.status.revision, active.revision);
        }
        assert!(statuses.try_recv().is_err());
        assert!(batches.try_recv().is_err());

        assert!(
            publish_internal(&state, publish_request(old_id, active.revision))
                .await
                .is_err()
        );
        assert!(
            publish_internal(&state, publish_request(active.session_id, active.revision))
                .await
                .unwrap()
        );
        let (header, payload) = read_packet(&mut socket).await;
        assert_eq!(header, 0x30);
        assert_eq!(payload.last(), Some(&42));

        // A real PUBLISH received by the replacement carries its connection stamp.
        socket.write_all(&[0x30, 4, 0, 1, b't', 7]).await.unwrap();
        let batch = batches.recv().await.unwrap();
        assert_eq!(batch.session_id, active.session_id);
        assert_eq!(batch.revision, active.revision);
        assert_eq!(batch.messages[0].payload, [7]);
        state.stop(&events, None, "disconnected").await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn automatic_reconnect_rejects_publishes_for_the_previous_socket() {
    timeout(Duration::from_secs(4), async {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let config = test_config(listener.local_addr().unwrap().port());
        let state = MqttState::default();
        let (status_tx, mut statuses) = mpsc::unbounded_channel();
        let (batch_tx, _batches) = mpsc::unbounded_channel();
        let events = RecordedEvents {
            statuses: status_tx,
            batches: batch_tx,
        };

        let connect = {
            let (state, events) = (state.clone(), events.clone());
            tokio::spawn(async move { state.connect(events, config).await })
        };
        let mut first = accept_connect(&listener).await;
        first.write_all(&[0x20, 2, 0, 0]).await.unwrap();
        assert_eq!(connect.await.unwrap(), Ok(true));
        let before = await_status(&mut statuses, "connected").await;
        drop(first);
        await_status(&mut statuses, "reconnecting").await;

        let mut second = accept_connect(&listener).await;
        second.write_all(&[0x20, 2, 0, 0]).await.unwrap();
        let after = await_status(&mut statuses, "connected").await;
        assert_eq!(before.session_id, after.session_id);
        assert!(after.revision > before.revision);
        assert!(
            publish_internal(&state, publish_request(before.session_id, before.revision))
                .await
                .is_err()
        );
        assert!(
            publish_internal(&state, publish_request(after.session_id, after.revision))
                .await
                .unwrap()
        );
        assert_eq!(read_packet(&mut second).await.0, 0x30);
        state.stop(&events, None, "disconnected").await;
    })
    .await
    .unwrap();
}
