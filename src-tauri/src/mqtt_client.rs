pub mod local_broker;
mod poll;
#[cfg(test)]
mod tests;

use poll::poll_with_batch;

use rumqttc::{
    AsyncClient, Event, EventLoop, Incoming, LastWill, MqttOptions, QoS, SubscribeFilter,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::sync::{oneshot, Mutex as AsyncMutex};
use tokio::task::JoinHandle;
use tracing::warn;

const MQTT_MESSAGE_BATCH_MAX_LEN: usize = 64;
const MQTT_MESSAGE_BATCH_INTERVAL_MS: u64 = 16;

// ==================== Payload Types ====================

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MqttStatusPayload {
    pub status: String,
    pub connected: bool,
    pub reconnect_attempt: u32,
    pub client_id: Option<String>,
    pub revision: u64,
    pub session_id: u64,
}

impl Default for MqttStatusPayload {
    fn default() -> Self {
        Self {
            status: "disconnected".to_string(),
            connected: false,
            reconnect_attempt: 0,
            client_id: None,
            revision: 0,
            session_id: 0,
        }
    }
}

#[derive(Serialize, Clone)]
pub struct MqttMessagePayload {
    pub topic: String,
    pub payload: Vec<u8>,
}

// ==================== Config ====================

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LastWillConfig {
    pub topic: String,
    pub payload: Vec<u8>,
    pub qos: Option<u8>,
    pub retain: Option<bool>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MqttConfig {
    pub host: String,
    pub port: u16,
    pub username: Option<String>,
    pub password: Option<String>,
    pub client_id: Option<String>,
    pub topics: Option<Vec<String>>,
    /// MQTT keep-alive interval (seconds). Default: 10.
    pub keep_alive_secs: Option<u16>,
    /// Clean session flag. Default: true.
    pub clean_session: Option<bool>,
    /// Enable automatic reconnect on unexpected disconnect. Default: true.
    pub auto_reconnect: Option<bool>,
    /// Initial reconnect delay (ms). Default: 1000. Doubles with each failed attempt up to 30s.
    pub reconnect_initial_ms: Option<u64>,
    /// Default subscription QoS (0/1/2). Default: 1.
    pub subscribe_qos: Option<u8>,
    /// Last-will and testament message published by the broker on unexpected disconnect.
    pub last_will: Option<LastWillConfig>,
}

// ==================== State ====================

#[derive(Default)]
pub struct MqttStats {
    pub messages_received: AtomicU64,
    pub messages_sent: AtomicU64,
    pub bytes_received: AtomicU64,
    pub bytes_sent: AtomicU64,
    pub reconnect_attempts: AtomicU64,
}

#[derive(Clone, Default)]
pub struct MqttState {
    connection: Arc<Mutex<Connection>>,
    transitions: Arc<AsyncMutex<()>>,
    stats: Arc<MqttStats>,
}

#[derive(Default)]
struct Connection {
    status: MqttStatusPayload,
    session: Option<Session>,
}

struct Session {
    client: AsyncClient,
    task: JoinHandle<()>,
    subscriptions: BTreeSet<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MessageBatch {
    session_id: u64,
    revision: u64,
    messages: Vec<MqttMessagePayload>,
}

trait MqttEvents: Clone + Send + Sync + 'static {
    fn status(&self, status: &MqttStatusPayload);
    fn messages(&self, batch: MessageBatch);
}

impl MqttEvents for AppHandle {
    fn status(&self, status: &MqttStatusPayload) {
        let _ = self.emit("mqtt-status", status);
    }

    fn messages(&self, batch: MessageBatch) {
        let _ = self.emit("mqtt-message-batch", &batch);
    }
}

impl Connection {
    fn owns_session(&self, session_id: u64) -> bool {
        self.session.is_some() && self.status.session_id == session_id
    }

    fn update_status(
        &mut self,
        events: &impl MqttEvents,
        status: &str,
        reconnect_attempt: u32,
        client_id: Option<&str>,
    ) {
        self.status.status = status.to_owned();
        self.status.connected = status == "connected";
        self.status.client_id = client_id.map(str::to_owned);
        self.status.reconnect_attempt = reconnect_attempt;
        self.status.revision += 1;
        events.status(&self.status);
    }

    fn set_session_status(
        &mut self,
        events: &impl MqttEvents,
        session_id: u64,
        status: &str,
        reconnect_attempt: u32,
        client_id: Option<&str>,
    ) -> bool {
        if !self.owns_session(session_id) {
            return false;
        }

        self.update_status(events, status, reconnect_attempt, client_id);
        true
    }

    fn emit_batch(
        &self,
        events: &impl MqttEvents,
        session_id: u64,
        pending: &mut Vec<MqttMessagePayload>,
    ) {
        if !self.owns_session(session_id) || !self.status.connected {
            pending.clear();
        } else if !pending.is_empty() {
            events.messages(MessageBatch {
                session_id,
                revision: self.status.revision,
                messages: std::mem::take(pending),
            });
        }
    }

    fn retire(
        &mut self,
        events: &impl MqttEvents,
        expected_session: Option<u64>,
        status: &str,
    ) -> Option<Session> {
        if expected_session.is_some_and(|id| !self.owns_session(id)) {
            return None;
        }

        let retired = self.session.take();
        self.update_status(events, status, 0, None);
        retired
    }
}

// Stop only the resources detached under the state lock. The transition lock
// also prevents a new handshake (possibly with the same ID) until this socket closes.
async fn close_session(retired: Option<Session>) {
    if let Some(session) = retired {
        session.task.abort();
        let _ = session.task.await;
    }
}

fn qos_from_u8(value: u8) -> QoS {
    match value {
        2 => QoS::ExactlyOnce,
        0 => QoS::AtMostOnce,
        _ => QoS::AtLeastOnce,
    }
}

fn normalize_topics(topics: Vec<String>) -> impl Iterator<Item = String> {
    topics.into_iter().filter_map(|topic| {
        let topic = topic.trim();
        (!topic.is_empty()).then(|| topic.to_owned())
    })
}

fn build_mqtt_options(config: &MqttConfig, client_id: &str) -> MqttOptions {
    let mut opts = MqttOptions::new(client_id, &config.host, config.port);
    opts.set_keep_alive(std::time::Duration::from_secs(
        config.keep_alive_secs.unwrap_or(10) as u64,
    ));
    opts.set_clean_session(config.clean_session.unwrap_or(true));

    if let (Some(username), Some(password)) = (&config.username, &config.password) {
        opts.set_credentials(username.clone(), password.clone());
    }

    if let Some(lw) = &config.last_will {
        let will = LastWill::new(
            lw.topic.clone(),
            lw.payload.clone(),
            qos_from_u8(lw.qos.unwrap_or(1)),
            lw.retain.unwrap_or(false),
        );
        opts.set_last_will(will);
    }

    opts
}

// ==================== Commands ====================

impl MqttState {
    async fn connect(
        &self,
        events: impl MqttEvents,
        mut config: MqttConfig,
    ) -> Result<bool, String> {
        let client_id = config.client_id.clone().unwrap_or_else(|| {
            format!(
                "bnguclient_client_{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_secs()
            )
        });
        let subscriptions = normalize_topics(config.topics.take().unwrap_or_default()).collect();

        let (session_id, handshake) = {
            let _transition = self.transitions.lock().await;
            let retired = {
                let mut connection = self.connection.lock().unwrap();
                if connection.session.is_some() {
                    connection.retire(&events, None, "disconnected")
                } else {
                    None
                }
            };
            close_session(retired).await;

            let (client, eventloop) = AsyncClient::new(build_mqtt_options(&config, &client_id), 50);
            let (acknowledge, handshake) = oneshot::channel();
            let mut connection = self.connection.lock().unwrap();
            let session_id = connection.status.session_id + 1;
            let task = tokio::spawn(run_connection(
                self.clone(),
                events.clone(),
                ConnectionWorker {
                    session_id,
                    client_id,
                    config,
                    eventloop,
                    acknowledge: Some(acknowledge),
                },
            ));
            connection.session = Some(Session {
                client,
                task,
                subscriptions,
            });
            connection.status.session_id = session_id;
            connection.update_status(&events, "connecting", 0, None);
            (session_id, handshake)
        };

        let error = match tokio::time::timeout(Duration::from_secs(5), handshake).await {
            Ok(Ok(Ok(()))) if self.connection.lock().unwrap().owns_session(session_id) => {
                return Ok(true);
            }
            Ok(Ok(Ok(()))) => "MQTT connection was cancelled.".to_owned(),
            Ok(Ok(Err(error))) => error,
            Ok(Err(_)) => {
                "MQTT connection ended before the broker confirmed the session.".to_owned()
            }
            Err(_) => {
                "MQTT connection timed out while waiting for broker acknowledgement.".to_owned()
            }
        };
        self.stop(&events, Some(session_id), "error").await;
        Err(error)
    }

    async fn stop(&self, events: &impl MqttEvents, session_id: Option<u64>, status: &str) {
        let _transition = self.transitions.lock().await;
        let retired = self
            .connection
            .lock()
            .unwrap()
            .retire(events, session_id, status);
        close_session(retired).await;
    }
}

struct ConnectionWorker {
    session_id: u64,
    client_id: String,
    config: MqttConfig,
    eventloop: EventLoop,
    acknowledge: Option<oneshot::Sender<Result<(), String>>>,
}

async fn run_connection(state: MqttState, events: impl MqttEvents, mut worker: ConnectionWorker) {
    let id = worker.session_id;
    let subscribe_qos = qos_from_u8(worker.config.subscribe_qos.unwrap_or(1));
    let reconnect_initial = worker.config.reconnect_initial_ms.unwrap_or(1000).max(100);
    let mut reconnect_delay = reconnect_initial;
    let mut reconnect_attempt = 0;
    let mut pending = Vec::with_capacity(MQTT_MESSAGE_BATCH_MAX_LEN);
    let mut ticks = tokio::time::interval(Duration::from_millis(MQTT_MESSAGE_BATCH_INTERVAL_MS));
    ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    loop {
        let flush = |pending: &mut Vec<MqttMessagePayload>| {
            if pending.is_empty() {
                return;
            }
            state
                .connection
                .lock()
                .unwrap()
                .emit_batch(&events, id, pending);
        };
        let notification = poll_with_batch(worker.eventloop.poll(), &mut ticks, || {
            flush(&mut pending);
        })
        .await;
        let failure = match notification {
            Ok(Event::Incoming(Incoming::ConnAck(_))) => {
                let mut connection = state.connection.lock().unwrap();
                if !connection.owns_session(id) {
                    return;
                }
                let session = connection.session.as_ref().unwrap();
                let filters = session
                    .subscriptions
                    .iter()
                    .map(|topic| SubscribeFilter::new(topic.clone(), subscribe_qos));
                if !session.subscriptions.is_empty() {
                    if let Err(error) = session.client.try_subscribe_many(filters) {
                        warn!(%error, "failed to subscribe to MQTT topics");
                    }
                }
                reconnect_attempt = 0;
                reconnect_delay = reconnect_initial;
                connection.update_status(&events, "connected", 0, Some(&worker.client_id));
                if let Some(acknowledge) = worker.acknowledge.take() {
                    let _ = acknowledge.send(Ok(()));
                }
                continue;
            }
            Ok(Event::Incoming(Incoming::Publish(packet))) => {
                state
                    .stats
                    .messages_received
                    .fetch_add(1, Ordering::Relaxed);
                state
                    .stats
                    .bytes_received
                    .fetch_add(packet.payload.len() as u64, Ordering::Relaxed);
                pending.push(MqttMessagePayload {
                    topic: packet.topic,
                    payload: packet.payload.to_vec(),
                });
                if pending.len() >= MQTT_MESSAGE_BATCH_MAX_LEN {
                    flush(&mut pending);
                }
                continue;
            }
            Ok(Event::Incoming(Incoming::Disconnect)) => {
                "Broker disconnected the MQTT client.".to_owned()
            }
            Ok(_) => continue,
            Err(error) => format!("MQTT connection failed: {error}"),
        };

        pending.clear();
        if let Some(acknowledge) = worker.acknowledge.take() {
            let _ = acknowledge.send(Err(failure));
            return;
        }

        warn!(%failure, "MQTT connection lost");
        if !worker.config.auto_reconnect.unwrap_or(true) {
            state.connection.lock().unwrap().set_session_status(
                &events,
                id,
                "disconnected",
                0,
                None,
            );
            return;
        }
        reconnect_attempt += 1;
        if !state.connection.lock().unwrap().set_session_status(
            &events,
            id,
            "reconnecting",
            reconnect_attempt,
            None,
        ) {
            return;
        }
        state
            .stats
            .reconnect_attempts
            .fetch_add(1, Ordering::Relaxed);
        tokio::time::sleep(Duration::from_millis(reconnect_delay)).await;
        reconnect_delay = (reconnect_delay.saturating_mul(2)).min(30_000);

        let mut connection = state.connection.lock().unwrap();
        if !connection.owns_session(id) {
            return;
        }
        let (client, eventloop) =
            AsyncClient::new(build_mqtt_options(&worker.config, &worker.client_id), 50);
        connection.session.as_mut().unwrap().client = client;
        worker.eventloop = eventloop;
    }
}

#[tauri::command]
pub async fn mqtt_connect(
    app: AppHandle,
    state: tauri::State<'_, MqttState>,
    config: MqttConfig,
) -> Result<bool, String> {
    state.connect(app, config).await
}

#[tauri::command]
pub async fn mqtt_disconnect(
    app: AppHandle,
    state: tauri::State<'_, MqttState>,
) -> Result<bool, String> {
    state.stop(&app, None, "disconnected").await;
    Ok(true)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MqttPublishArgs {
    pub topic: String,
    pub payload: Vec<u8>,
    pub qos: Option<u8>,
    pub retain: Option<bool>,
    pub session_id: u64,
    pub connection_revision: u64,
}

async fn publish_internal(state: &MqttState, data: MqttPublishArgs) -> Result<bool, String> {
    let client = {
        let connection = state.connection.lock().unwrap();
        if !connection.owns_session(data.session_id)
            || !connection.status.connected
            || connection.status.revision != data.connection_revision
        {
            return Err("MQTT publish belongs to an inactive connection".into());
        }
        connection.session.as_ref().unwrap().client.clone()
    };

    let qos = qos_from_u8(data.qos.unwrap_or(1));
    let payload_len = data.payload.len() as u64;

    client
        .publish(data.topic, qos, data.retain.unwrap_or(false), data.payload)
        .await
        .map_err(|error| format!("Publish failed: {error}"))?;

    state.stats.messages_sent.fetch_add(1, Ordering::Relaxed);
    state
        .stats
        .bytes_sent
        .fetch_add(payload_len, Ordering::Relaxed);

    Ok(true)
}

#[tauri::command]
pub async fn mqtt_publish(
    state: tauri::State<'_, MqttState>,
    data: MqttPublishArgs,
) -> Result<bool, String> {
    publish_internal(&state, data).await
}

/// Raw publish — identical to `mqtt_publish` but semantically reserved for payloads
/// that the frontend has already serialized (e.g., pre-encoded protobuf or JSON).
/// Exposed separately so callers can bypass frontend encoding helpers.
#[tauri::command]
pub async fn mqtt_publish_raw(
    state: tauri::State<'_, MqttState>,
    data: MqttPublishArgs,
) -> Result<bool, String> {
    publish_internal(&state, data).await
}

#[tauri::command]
pub async fn mqtt_subscribe(
    state: tauri::State<'_, MqttState>,
    topics: Vec<String>,
) -> Result<bool, String> {
    let (client, filters) = {
        let mut connection = state.connection.lock().unwrap();
        let connected = connection.status.connected;
        let session = connection
            .session
            .as_mut()
            .ok_or("MQTT session not active")?;
        let filters: Vec<_> = normalize_topics(topics)
            .filter(|topic| session.subscriptions.insert(topic.clone()))
            .map(|topic| SubscribeFilter::new(topic, QoS::AtLeastOnce))
            .collect();
        (connected.then(|| session.client.clone()), filters)
    };
    if let Some(client) = client.filter(|_| !filters.is_empty()) {
        client
            .subscribe_many(filters)
            .await
            .map_err(|error| format!("Subscribe failed: {error}"))?;
    }
    Ok(true)
}

#[tauri::command]
pub async fn mqtt_unsubscribe(
    state: tauri::State<'_, MqttState>,
    topics: Vec<String>,
) -> Result<bool, String> {
    let (client, topics) = {
        let mut connection = state.connection.lock().unwrap();
        let connected = connection.status.connected;
        let session = connection
            .session
            .as_mut()
            .ok_or("MQTT session not active")?;
        let topics: Vec<_> = normalize_topics(topics)
            .filter(|topic| session.subscriptions.remove(topic))
            .collect();
        (connected.then(|| session.client.clone()), topics)
    };
    if let Some(client) = client {
        for topic in topics {
            client
                .unsubscribe(topic.clone())
                .await
                .map_err(|error| format!("Unsubscribe failed for {topic}: {error}"))?;
        }
    }
    Ok(true)
}

#[tauri::command]
pub async fn mqtt_get_status(
    state: tauri::State<'_, MqttState>,
) -> Result<serde_json::Value, String> {
    Ok(serde_json::json!(state.connection.lock().unwrap().status))
}

#[tauri::command]
pub async fn mqtt_get_stats(
    state: tauri::State<'_, MqttState>,
) -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({
        "messagesReceived": state.stats.messages_received.load(Ordering::Relaxed),
        "messagesSent": state.stats.messages_sent.load(Ordering::Relaxed),
        "bytesReceived": state.stats.bytes_received.load(Ordering::Relaxed),
        "bytesSent": state.stats.bytes_sent.load(Ordering::Relaxed),
        "reconnectAttempts": state.stats.reconnect_attempts.load(Ordering::Relaxed),
    }))
}

#[tauri::command]
pub async fn mqtt_reset_stats(state: tauri::State<'_, MqttState>) -> Result<bool, String> {
    state.stats.messages_received.store(0, Ordering::Relaxed);
    state.stats.messages_sent.store(0, Ordering::Relaxed);
    state.stats.bytes_received.store(0, Ordering::Relaxed);
    state.stats.bytes_sent.store(0, Ordering::Relaxed);
    state.stats.reconnect_attempts.store(0, Ordering::Relaxed);
    Ok(true)
}
