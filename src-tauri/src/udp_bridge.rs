//! UDP video bridge.
//!
//! Assemble UDP fragments and present HEVC on the GPU when available.
//! The compatibility path publishes JPEG frames over a loopback stream.
//!
//! Submodules:
//! - [`stats`]         — lock-free statistics (`AtomicStats`, `UdpStats`).
//! - [`assembly`]      — fragment reorder + per-frame buffer pool.
//! - [`codec_detect`]  — JPEG / H.264 / H.265 NAL parsing + keyframe detection.
//! - [`mjpeg`]         — backend MJPEG fallback HTTP stream server.

mod assembly;
mod codec_detect;
mod mjpeg;
mod stats;

use std::collections::{HashMap, VecDeque};
use std::net::IpAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex as StdMutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use socket2::{Domain, Protocol, Socket, Type};
#[cfg(windows)]
use tauri::Manager;
use tauri::{
    ipc::{Channel, InvokeResponseBody},
    AppHandle, Emitter,
};
use tokio::net::UdpSocket;
use tokio::sync::Notify;
use tokio::task::JoinHandle;
use tracing::{error, info, warn};

use crate::video_decoder::SmartDecoder;

use self::assembly::{drop_in_flight_frame, drop_stale_in_flight_frames, FrameAssembly, FramePool};
use self::codec_detect::detect_frame_type;
use self::mjpeg::{MjpegStreamServer, MJPEG_FALLBACK_MAX_FPS, MJPEG_FALLBACK_QUALITY};
use self::stats::AtomicStats;

// ==================== Public types ====================

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UdpConfig {
    pub host: String,
    #[serde(default)]
    pub source_host: Option<String>,
    pub port: u16,
    pub buffer_size: usize,
    #[serde(default)]
    pub requested_codec: Option<String>,
    #[serde(default)]
    pub codec_decision_reason: Option<String>,
    pub codec: String, // Backend decode output; renderer selects native GPU or MJPEG.
    #[serde(default)]
    pub jpeg_quality: Option<u8>, // Backend MJPEG fallback quality.
    #[serde(default)]
    pub renderer: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FrameInfo {
    pub r#type: String, // "jpeg", "h264", "h265", "unknown"
    pub is_keyframe: bool,
    pub timestamp: u64,
    pub nal_type: Option<u8>,
    #[serde(skip)]
    pub sequence: u16,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LatestMjpegFrame {
    pub success: bool,
    pub seq: u64,
    pub width: u32,
    pub height: u32,
    pub image: String,
}

// ==================== Bridge state ====================

/// Each receiver owns its own output. A late decoder failure cannot switch
/// the next session, and the native path never starts a JPEG server.
struct StreamOutput {
    auto_fallback: bool,
    auto_detect: bool,
    mjpeg: OnceLock<MjpegStreamServer>,
}

impl StreamOutput {
    fn new(renderer: &str, codec: &str, native_available: bool) -> Result<Self, String> {
        let native = match renderer {
            "auto" => native_available && matches!(codec, "auto" | "h265"),
            "native" if !native_available => {
                return Err("此版本未包含原生硬解，请选择兼容显示".into())
            }
            "native" if codec == "mjpeg" => return Err("原生硬解需要 H.265 视频".into()),
            "native" => true,
            "mjpeg" => false,
            _ => return Err("Unknown video renderer".into()),
        };
        let output = Self {
            auto_fallback: renderer == "auto",
            auto_detect: renderer == "auto" && codec == "auto",
            mjpeg: OnceLock::new(),
        };
        if !native {
            output.start_mjpeg()?;
        }
        Ok(output)
    }

    fn start_mjpeg(&self) -> Result<(), String> {
        if self.mjpeg.get().is_none() {
            let server = MjpegStreamServer::start()?;
            // A detected JPEG and a native startup error can race. Keep one server.
            let _ = self.mjpeg.set(server);
        }
        Ok(())
    }

    fn native_failed(&self, reason: &str) -> Result<(), String> {
        if !self.auto_fallback {
            return Err(format!("原生硬解失败：{reason}，可切换兼容显示"));
        }
        warn!(%reason, "native video unavailable, switching to FFmpeg compatibility output");
        self.start_mjpeg()
    }

    fn url(&self) -> Option<String> {
        self.mjpeg.get().map(|server| server.url.clone())
    }
}

#[test]
fn automatic_hevc_uses_native_until_a_failure_then_reuses_one_mjpeg_server() {
    for codec in ["auto", "h265"] {
        let output = StreamOutput::new("auto", codec, true).unwrap();
        assert!(output.url().is_none());
        output.native_failed("device unavailable").unwrap();
        let url = output.url().unwrap();
        assert!(url.starts_with("http://127.0.0.1:"));
        output.native_failed("device lost").unwrap();
        assert_eq!(output.url().unwrap(), url);
        let next = StreamOutput::new("auto", codec, true).unwrap();
        assert!(next.url().is_none());
    }
}

#[test]
fn renderer_selection_respects_explicit_choices_and_non_native_inputs() {
    let native = StreamOutput::new("native", "h265", true).unwrap();
    assert!(native.native_failed("device unavailable").is_err());
    assert!(native.url().is_none());
    assert!(StreamOutput::new("native", "h265", false).is_err());
    assert!(StreamOutput::new("native", "mjpeg", true).is_err());
    for (renderer, codec, available) in [
        ("auto", "mjpeg", true),
        ("auto", "h265", false),
        ("mjpeg", "h265", true),
    ] {
        let output = StreamOutput::new(renderer, codec, available).unwrap();
        assert!(output.url().is_some());
    }
}

pub struct UdpBridgeState {
    pub config: StdMutex<Option<UdpConfig>>,
    pub stats: Arc<AtomicStats>,
    pub running_task: StdMutex<Option<JoinHandle<()>>>,
    output: StdMutex<Option<Arc<StreamOutput>>>,
    /// Current abort signal. Replaced on every start so the previous
    /// receive loop's notification can never affect the new run.
    pub abort_handle: StdMutex<Arc<Notify>>,
    /// Serializes start/stop so rapid reconnects cannot spawn two
    /// concurrent receive loops binding the same port.
    pub lifecycle: tokio::sync::Mutex<()>,
}

impl Default for UdpBridgeState {
    fn default() -> Self {
        Self {
            config: StdMutex::new(None),
            stats: Arc::new(AtomicStats::default()),
            running_task: StdMutex::new(None),
            output: StdMutex::new(None),
            abort_handle: StdMutex::new(Arc::new(Notify::new())),
            lifecycle: tokio::sync::Mutex::new(()),
        }
    }
}

impl UdpBridgeState {
    pub fn latest_mjpeg_frame_bytes(&self) -> Option<(u64, u32, u32, Vec<u8>)> {
        let broadcaster = {
            let guard = self.output.lock().unwrap();
            let server = guard.as_ref()?.mjpeg.get()?;
            Arc::clone(&server.broadcaster)
        };

        broadcaster.latest()
    }
}

// ==================== Constants ====================

/// Protocol header: [frame_number(2B) | fragment_index(2B) | total_frame_size(4B)]
const FRAME_HEADER_SIZE: usize = 8;

/// Default UDP receive buffer for the low-latency profile.
/// The UI can override this. Keep the fallback modest so packet loss is visible
/// as frame drops instead of seconds of stale kernel-buffered video.
const DEFAULT_RECV_BUFFER_SIZE: usize = 4 * 1024 * 1024;

/// Frame buffer pool capacity.
const FRAME_POOL_CAPACITY: usize = 8;

/// Maximum number of partially received frames tracked at once.
/// 1080p UDP fragmentation can leave several frame assemblies active during
/// packet reordering. Keep this bounded so stale frames cannot dominate memory.
const MAX_IN_FLIGHT_FRAMES: usize = 16;

/// Refuse malformed frame headers that would allocate huge buffers.
const MAX_FRAME_SIZE: u32 = 16 * 1024 * 1024;

/// Maximum number of compressed H.265 access units queued for the background decoder.
/// Dependent codecs cannot drop arbitrary delta frames without losing decoder
/// references. Keep only a short contiguous queue and jump forward on keyframes.
const H265_DECODE_QUEUE_CAPACITY: usize = 6;

// Starting a hardware decoder may take hundreds of milliseconds. Preserve a
// bounded contiguous GOP during startup, then return to the short live queue
// once decoded output is available and the startup backlog has drained.
const H265_STARTUP_QUEUE_CAPACITY: usize = 120;

/// Drop incomplete fragmented frames quickly. With the fixed UDP protocol we
/// cannot repair lost fragments, so waiting longer only preserves stale video.
const FRAME_ASSEMBLY_TIMEOUT: Duration = Duration::from_millis(120);
const FRAME_ASSEMBLY_SWEEP_INTERVAL: Duration = Duration::from_millis(20);

// ==================== H.265 background decoder ====================

struct PendingH265Frame {
    data: Vec<u8>,
    enqueued_at: Instant,
    is_keyframe: bool,
    reset_decoder: bool,
    sequence: u16,
}

struct H265DecodeQueue {
    frames: VecDeque<PendingH265Frame>,
    needs_keyframe: bool,
    warming_up: bool,
}

struct H265Worker {
    alive: Arc<AtomicBool>,
    slot: Arc<(StdMutex<H265DecodeQueue>, Condvar)>,
    handle: Option<thread::JoinHandle<()>>,
}

impl H265Worker {
    fn stop(&mut self) {
        let Some(handle) = self.handle.take() else {
            return;
        };
        {
            // Synchronize with the empty-queue check so the worker cannot
            // miss a stop notification just before going to sleep.
            let (lock, cvar) = &*self.slot;
            let _guard = lock.lock().unwrap_or_else(|err| err.into_inner());
            self.alive.store(false, Ordering::Relaxed);
            cvar.notify_all();
        }
        let _ = handle.join();
    }
}

impl Drop for H265Worker {
    fn drop(&mut self) {
        self.stop();
    }
}

// ==================== Commands ====================

/// Internal stop helper; caller must hold the lifecycle lock.
/// Aborts the receive loop AND awaits its completion so the UDP
/// socket FD is fully released before the caller attempts to rebind.
async fn stop_internal(state: &UdpBridgeState) -> Result<bool, String> {
    let notify = state.abort_handle.lock().unwrap().clone();
    notify.notify_waiters();
    let old_task = state.running_task.lock().unwrap().take();
    if let Some(mut task) = old_task {
        tokio::select! {
            result = &mut task => {
                let _ = result;
            }
            _ = tokio::time::sleep(Duration::from_millis(1500)) => {
                warn!("receive loop did not stop in time; aborting task");
                task.abort();
                let _ = task.await;
            }
        }
    }
    // MjpegStreamServer::drop stops the listener when the receiver has exited.
    state.output.lock().unwrap().take();
    Ok(true)
}

fn create_receiver_socket() -> std::io::Result<Socket> {
    let socket = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    // Windows otherwise allows 0.0.0.0 to bind over an existing interface-specific
    // listener, which receives the packets intended for the cockpit.
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawSocket;
        use windows_sys::Win32::Networking::WinSock::{
            setsockopt, WSAGetLastError, SOCKET_ERROR, SOL_SOCKET, SO_EXCLUSIVEADDRUSE,
        };
        let enabled: i32 = 1;
        // SAFETY: socket owns a valid handle and the i32 lives through the synchronous call.
        let result = unsafe {
            setsockopt(
                socket.as_raw_socket() as usize,
                SOL_SOCKET,
                SO_EXCLUSIVEADDRUSE,
                std::ptr::addr_of!(enabled).cast(),
                std::mem::size_of_val(&enabled) as i32,
            )
        };
        if result == SOCKET_ERROR {
            // SAFETY: reads the error code for this thread's last Winsock call.
            return Err(std::io::Error::from_raw_os_error(unsafe {
                WSAGetLastError()
            }));
        }
    }
    Ok(socket)
}

#[test]
fn wildcard_video_listener_cannot_steal_a_bound_interface_port() {
    let existing = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    let address = std::net::SocketAddr::from(([0, 0, 0, 0], existing.local_addr().unwrap().port()));
    let socket = create_receiver_socket().unwrap();
    assert!(socket.bind(&address.into()).is_err());
    drop(existing);
    create_receiver_socket()
        .unwrap()
        .bind(&address.into())
        .unwrap();
}

#[tauri::command]
pub async fn udp_stream_start(
    app: AppHandle,
    state: tauri::State<'_, UdpBridgeState>,
    config: UdpConfig,
    frame_channel: Channel<InvokeResponseBody>,
) -> Result<serde_json::Value, String> {
    // Serialize start/stop to prevent double receive loops on rapid reconnect.
    let _lifecycle_guard = state.lifecycle.lock().await;

    // Stop existing stream (awaits task termination so the socket is released).
    stop_internal(&state).await?;

    // Reset stats
    state.stats.reset();

    // Install a fresh abort signal for this run; stale notifications from
    // prior runs cannot affect the new receive loop.
    let abort_notify = Arc::new(Notify::new());
    {
        let mut abort_slot = state.abort_handle.lock().unwrap();
        *abort_slot = abort_notify.clone();
    }

    // Save config
    {
        let mut cfg_lock = state.config.lock().unwrap();
        *cfg_lock = Some(config.clone());
    }

    let bind_addr = format!("{}:{}", config.host, config.port);

    // ---------- socket2: OS-level buffer tuning ----------
    let socket2 =
        create_receiver_socket().map_err(|e| format!("Failed to create socket: {}", e))?;

    // Set receive buffer BEFORE bind. In a low-latency video path, a very large
    // kernel buffer hides packet loss by queueing stale frames, so respect the
    // UI low-latency value and use a modest default only when it is unset.
    let requested_recv_buffer_size = if config.buffer_size > 0 {
        config.buffer_size
    } else {
        DEFAULT_RECV_BUFFER_SIZE
    };
    if let Err(e) = socket2.set_recv_buffer_size(requested_recv_buffer_size) {
        warn!(
            requested = requested_recv_buffer_size,
            error = %e,
            "failed to set SO_RCVBUF"
        );
    }
    let actual_buf = socket2.recv_buffer_size().unwrap_or(0);
    info!(
        requested = requested_recv_buffer_size,
        actual = actual_buf,
        "SO_RCVBUF tuning"
    );

    socket2.set_nonblocking(true).map_err(|e| e.to_string())?;

    let addr: std::net::SocketAddr = bind_addr
        .parse()
        .map_err(|e| format!("Invalid bind address '{}': {}", bind_addr, e))?;
    socket2.bind(&addr.into()).map_err(|e| match e.kind() {
        std::io::ErrorKind::AddrInUse => {
            format!("UDP 端口已被占用（{bind_addr}），请检查其他接收程序")
        }
        _ => format!("无法监听 UDP {bind_addr}（{e}）"),
    })?;

    let std_socket: std::net::UdpSocket = socket2.into();
    let socket = UdpSocket::from_std(std_socket)
        .map_err(|e| format!("Failed to convert to async socket: {}", e))?;

    info!(addr = %bind_addr, "UDP listening (high-perf assembly engine)");

    let requested_output_codec = config.codec.clone();
    let output = Arc::new(StreamOutput::new(
        config.renderer.as_deref().unwrap_or("auto"),
        config.requested_codec.as_deref().unwrap_or("auto"),
        crate::native_video::AVAILABLE,
    )?);
    let native_target = if output.mjpeg.get().is_none() {
        #[cfg(windows)]
        {
            let hwnd = app
                .get_webview_window("main")
                .ok_or_else(|| "Main window unavailable".to_string())
                .and_then(|window| window.hwnd().map_err(|e| e.to_string()));
            match hwnd {
                Ok(hwnd) => Some((
                    hwnd.0 as usize,
                    app.state::<crate::native_video::NativeVideoState>()
                        .0
                        .clone(),
                )),
                Err(reason) => {
                    output.native_failed(&reason)?;
                    None
                }
            }
        }
        #[cfg(not(windows))]
        {
            return Err("原生硬解目前仅支持 Windows".into());
        }
    } else {
        None
    };
    let native = native_target.is_some();
    let output_codec = if native { "native" } else { "mjpeg" }.to_string();
    if requested_output_codec != "mjpeg" && !native {
        info!(
            requested_output_codec = %requested_output_codec,
            "frontend compressed passthrough disabled; forcing backend MJPEG output"
        );
    }
    let source_filter = parse_source_host_filter(config.source_host.as_deref())?;
    let jpeg_quality = config.jpeg_quality.unwrap_or(MJPEG_FALLBACK_QUALITY);
    let mjpeg_stream_url = output.url();
    *state.output.lock().unwrap() = Some(output.clone());

    let stats = state.stats.clone();
    let app_handle = app.clone();
    let channel = frame_channel.clone();
    info!(
        codec = %output_codec,
        mode = if native { "native GPU surface" } else { "backend MJPEG stream" },
        "output codec mode"
    );
    info!(
        requested = config.requested_codec.as_deref().unwrap_or("unknown"),
        effective = %output_codec,
        reason = config
            .codec_decision_reason
            .as_deref()
            .unwrap_or("not provided"),
        source_filter = source_filter
            .map(|ip| ip.to_string())
            .unwrap_or_else(|| "any".into()),
        "codec decision"
    );

    // Spawn async receive loop
    let handle = tokio::spawn(async move {
        udp_receive_loop(
            socket,
            abort_notify,
            stats,
            app_handle,
            channel,
            output_codec,
            source_filter,
            output,
            jpeg_quality,
            native_target,
        )
        .await;
    });

    {
        let mut task_guard = state.running_task.lock().unwrap();
        *task_guard = Some(handle);
    }

    Ok(serde_json::json!({
        "success": true,
        "mjpegStreamUrl": mjpeg_stream_url,
        "renderer": if native { "native" } else { "mjpeg" }
    }))
}

#[tauri::command]
pub async fn udp_stream_stop(state: tauri::State<'_, UdpBridgeState>) -> Result<bool, String> {
    let _lifecycle_guard = state.lifecycle.lock().await;
    stop_internal(&state).await
}

#[tauri::command]
pub async fn udp_stream_get_status(
    state: tauri::State<'_, UdpBridgeState>,
) -> Result<serde_json::Value, String> {
    let running = state
        .running_task
        .lock()
        .unwrap()
        .as_ref()
        .is_some_and(|task| !task.is_finished());
    let stats = state.stats.snapshot();
    let mjpeg_stream_url = state
        .output
        .lock()
        .unwrap()
        .as_ref()
        .and_then(|out| out.url());
    Ok(serde_json::json!({
        "running": running,
        "stats": stats,
        "mjpegStreamUrl": mjpeg_stream_url
    }))
}

#[tauri::command]
pub async fn udp_stream_get_latest_mjpeg_frame(
    state: tauri::State<'_, UdpBridgeState>,
) -> Result<Option<LatestMjpegFrame>, String> {
    let Some((seq, width, height, jpeg)) = state.latest_mjpeg_frame_bytes() else {
        return Ok(None);
    };

    Ok(Some(LatestMjpegFrame {
        success: true,
        seq,
        width,
        height,
        image: BASE64_STANDARD.encode(jpeg),
    }))
}

fn parse_source_host_filter(value: Option<&str>) -> Result<Option<IpAddr>, String> {
    let Some(raw) = value else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "0.0.0.0" || trimmed == "*" {
        return Ok(None);
    }
    trimmed
        .parse::<IpAddr>()
        .map(Some)
        .map_err(|e| format!("Invalid sourceHost '{}': {}", trimmed, e))
}

// ==================== Receive Loop ====================

/// Core receive loop with high-performance frame assembly.
///
/// Architecture:
/// ```text
/// UDP socket → parse header (in-place) → fragment write (zero-copy to frame buffer)
///            → frame complete? → detect codec → emit to frontend
///            → pool: recycle buffer
/// ```
#[allow(clippy::too_many_arguments)]
async fn udp_receive_loop(
    socket: UdpSocket,
    abort: Arc<Notify>,
    stats: Arc<AtomicStats>,
    app: AppHandle,
    frame_channel: Channel<InvokeResponseBody>,
    output_codec: String,
    source_filter: Option<IpAddr>,
    output: Arc<StreamOutput>,
    jpeg_quality: u8,
    native_target: Option<(usize, Arc<StdMutex<crate::native_video::Viewport>>)>,
) {
    // Pre-allocate receive buffer (max UDP datagram = ~65KB)
    let mut buf = vec![0u8; 65536];

    // Assembly state
    let mut in_flight_frames: HashMap<u16, FrameAssembly> =
        HashMap::with_capacity(MAX_IN_FLIGHT_FRAMES);
    let mut frame_order: VecDeque<u16> = VecDeque::with_capacity(MAX_IN_FLIGHT_FRAMES);
    let mut pool = FramePool::new(FRAME_POOL_CAPACITY);

    // Periodic stats emission state (sliding 1-second window)
    let mut stats_tick = tokio::time::interval(std::time::Duration::from_secs(1));
    stats_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut last_received_frames: u32 = 0;
    let mut last_total_bytes: u64 = 0;
    let mut last_assembly_sweep = Instant::now();

    // H.265 decoder — lazy-initialized on first H.265 frame
    let mut decoder: Option<SmartDecoder> = None;

    // H.265 async decode worker: bounded FIFO queue plus keyframe-gated reset.
    // This keeps inter-frame dependencies intact while preventing unbounded
    // latency growth when decode throughput is below source FPS.
    let h265_slot: Arc<(StdMutex<H265DecodeQueue>, Condvar)> = Arc::new((
        StdMutex::new(H265DecodeQueue {
            frames: VecDeque::with_capacity(H265_DECODE_QUEUE_CAPACITY),
            needs_keyframe: true,
            warming_up: true,
        }),
        Condvar::new(),
    ));
    let h265_alive = Arc::new(AtomicBool::new(true));
    let mut h265_worker: Option<H265Worker> = if output_codec != "h265" {
        let slot = Arc::clone(&h265_slot);
        let alive = Arc::clone(&h265_alive);
        let ch_w = frame_channel.clone();
        let stats_w = Arc::clone(&stats);
        let output_w = output.clone();
        let app_w = app.clone();
        let frame_interval = Duration::from_millis((1000 / MJPEG_FALLBACK_MAX_FPS.max(1)) as u64);
        let handle = std::thread::Builder::new()
            .name("udp-h265-decoder".into())
            .spawn(move || {
                let mut dec: Option<SmartDecoder> = None;
                let mut native_dec = match native_target {
                    Some((hwnd, viewport)) => match crate::native_video::NativePresenter::new(hwnd, viewport) {
                        Ok(decoder) => Some(decoder),
                        Err(e) => {
                            error!(error = %e, "native video initialization failed");
                            stats_w.errors.fetch_add(1, Ordering::Relaxed);
                            if let Err(error) = output_w.native_failed(&e) {
                                let _ = app_w.emit("udp-stream-error", error);
                                return;
                            }
                            None
                        }
                    },
                    None => None,
                };
                let mut last_publish = Instant::now()
                    .checked_sub(frame_interval)
                    .unwrap_or_else(Instant::now);
                while alive.load(Ordering::Relaxed) {
                    // Decode compressed frames in arrival order.
                    let pending_opt = {
                        let (lock, cvar) = &*slot;
                        let mut guard = lock.lock().unwrap();
                        while guard.frames.is_empty() && alive.load(Ordering::Relaxed) {
                            if native_dec.is_some() && output_w.mjpeg.get().is_some() {
                                native_dec = None;
                            }
                            guard = cvar.wait(guard).unwrap();
                        }
                        let pending = guard.frames.pop_front();
                        stats_w
                            .decode_queue_depth
                            .store(guard.frames.len() as u32, Ordering::Relaxed);
                        pending
                    };
                    let Some(pending) = pending_opt else { continue };
                    if !alive.load(Ordering::Relaxed) {
                        break;
                    }

                    stats_w.record_decode_queue_wait(pending.enqueued_at.elapsed());

                    if output_w.mjpeg.get().is_some() {
                        native_dec = None;
                    }
                    if let Some(d) = native_dec.as_mut() {
                        let began = Instant::now();
                        let result = d.decode(&pending.data, pending.sequence, pending.reset_decoder);
                        stats_w.record_decoder_call(began.elapsed());
                        stats_w.set_decoder_backend("native-d3d11va");
                        match result {
                            Ok(output) if output.frames > 0 => {
                                if crate::native_video::video_benchmark_config().is_some() {
                                    let _ = app_w.emit("video-benchmark-native-frame", output.sequence);
                                }
                                if stats_w.decoded_frames.load(Ordering::Relaxed) == 0 {
                                    info!(vendor = output.vendor, width = output.width, height = output.height, "native GPU video started");
                                }
                                stats_w.decoded_frames.fetch_add(output.frames, Ordering::Relaxed);
                                stats_w.received_frames.fetch_add(output.frames, Ordering::Relaxed);
                                stats_w.last_frame_time.store(crate::native_video::epoch_ms() as u64, Ordering::Relaxed);
                                stats_w.set_frame_dimensions(output.width, output.height, output.width, output.height);
                                let (lock, _) = &*slot;
                                let mut guard = lock.lock().unwrap();
                                if guard.frames.len() <= H265_DECODE_QUEUE_CAPACITY { guard.warming_up = false; }
                            }
                            Ok(_) => {},
                            Err(e) if e.recoverable => {
                                warn!(error = %e.message, "native HEVC bitstream error; waiting for keyframe");
                                let (lock, _) = &*slot;
                                let mut guard = lock.lock().unwrap();
                                let dropped = guard.frames.len() as u32;
                                guard.frames.clear(); guard.needs_keyframe = true; guard.warming_up = true;
                                stats_w.dropped_frames.fetch_add(dropped, Ordering::Relaxed);
                                stats_w.dropped_old_frames.fetch_add(dropped, Ordering::Relaxed);
                                stats_w.decode_queue_depth.store(0, Ordering::Relaxed);
                                stats_w.decoder_waiting_keyframe.store(true, Ordering::Relaxed);
                                stats_w.errors.fetch_add(1, Ordering::Relaxed);
                            }
                            Err(e) => {
                                error!(error = %e.message, "native video decode/present failed");
                                stats_w.errors.fetch_add(1, Ordering::Relaxed);
                                if let Err(error) = output_w.native_failed(&e.message) {
                                    let _ = app_w.emit("udp-stream-error", error);
                                    break;
                                }
                                native_dec = None;
                                // The replacement decoder can immediately reuse an IDR.
                                // A dependent frame must wait for a fresh keyframe.
                                if !pending.is_keyframe {
                                    let (lock, _) = &*slot;
                                    let mut guard = lock.lock().unwrap();
                                    let dropped = guard.frames.len() as u32;
                                    guard.frames.clear();
                                    guard.needs_keyframe = true;
                                    guard.warming_up = true;
                                    stats_w.dropped_frames.fetch_add(dropped + 1, Ordering::Relaxed);
                                    stats_w.decode_queue_depth.store(0, Ordering::Relaxed);
                                    stats_w.decoder_waiting_keyframe.store(true, Ordering::Relaxed);
                                    continue;
                                }
                            }
                        }
                        if native_dec.is_some() {
                            continue;
                        }
                    }

                    if pending.reset_decoder {
                        dec = None;
                    }
                    let d = dec.get_or_insert_with(|| SmartDecoder::new_for_mjpeg(jpeg_quality));
                    let decode_started = Instant::now();
                    let decode_result = d.decode_to_jpeg(&pending.data, jpeg_quality);
                    stats_w.record_decoder_call(decode_started.elapsed());
                    stats_w.set_decoder_backend(d.backend_name());
                    match decode_result {
                        Ok(Some(jpeg)) => {
                            stats_w.decoded_frames.fetch_add(1, Ordering::Relaxed);
                            {
                                let (lock, _) = &*slot;
                                let mut guard = lock.lock().unwrap();
                                if !guard.needs_keyframe
                                    && guard.frames.len() <= H265_DECODE_QUEUE_CAPACITY
                                {
                                    guard.warming_up = false;
                                }
                            }
                            let now = Instant::now();
                            if now.duration_since(last_publish) < frame_interval {
                                stats_w.dropped_old_frames.fetch_add(1, Ordering::Relaxed);
                                continue;
                            }
                            last_publish = now;
                            stats_w.received_frames.fetch_add(1, Ordering::Relaxed);
                            let ts = SystemTime::now()
                                .duration_since(UNIX_EPOCH)
                                .map(|d| d.as_millis() as u64)
                                .unwrap_or(0);
                            stats_w.last_frame_time.store(ts, Ordering::Relaxed);
                            if let Some(server) = output_w.mjpeg.get() {
                                stats_w.set_frame_dimensions(
                                    jpeg.width,
                                    jpeg.height,
                                    jpeg.width,
                                    jpeg.height,
                                );
                                server.broadcaster.publish(jpeg.data, jpeg.width, jpeg.height);
                            } else {
                                // Non-MJPEG fallback should be rare, but keep a compact
                                // JPEG IPC path instead of ever sending raw YUV again.
                                stats_w.set_frame_dimensions(
                                    jpeg.width,
                                    jpeg.height,
                                    jpeg.width,
                                    jpeg.height,
                                );
                                send_channel_frame(
                                    &ch_w,
                                    &stats_w,
                                    FRAME_TYPE_JPEG,
                                    true,
                                    &jpeg.data,
                                );
                            }
                        }
                        Ok(None) => { /* decoder buffering */ }
                        Err(e) => {
                            // Do NOT destroy the decoder here — tearing down FFmpeg costs ~100ms
                            // of startup plus a full GOP wait for the next keyframe. Log and
                            // let the decoder resync internally.
                            warn!(error = %e, "H.265 decode error; resetting and waiting for keyframe");
                            dec = None;
                            {
                                let (lock, _) = &*slot;
                                let mut guard = lock.lock().unwrap();
                                let dropped_old = guard.frames.len() as u32;
                                guard.frames.clear();
                                guard.needs_keyframe = true;
                                guard.warming_up = true;
                                stats_w
                                    .dropped_old_frames
                                    .fetch_add(dropped_old, Ordering::Relaxed);
                                stats_w
                                    .dropped_frames
                                    .fetch_add(dropped_old, Ordering::Relaxed);
                                stats_w.decode_queue_depth.store(0, Ordering::Relaxed);
                                stats_w
                                    .decoder_waiting_keyframe
                                    .store(true, Ordering::Relaxed);
                            }
                            stats_w.errors.fetch_add(1, Ordering::Relaxed);
                        }
                    }
                }
            })
            .expect("spawn h265 worker");
        Some(H265Worker {
            alive: h265_alive.clone(),
            slot: h265_slot.clone(),
            handle: Some(handle),
        })
    } else {
        None
    };

    loop {
        tokio::select! {
            _ = abort.notified() => {
                info!("receive loop terminated by abort signal");
                break;
            }
            _ = stats_tick.tick() => {
                drop_stale_in_flight_frames(
                    &mut in_flight_frames,
                    &mut frame_order,
                    &mut pool,
                    &stats,
                    FRAME_ASSEMBLY_TIMEOUT,
                );
                last_assembly_sweep = Instant::now();
                // Emit per-second stats: FPS & bitrate (bytes/s)
                let rx_frames = stats.received_frames.load(Ordering::Relaxed);
                let total_bytes = stats.total_bytes.load(Ordering::Relaxed);
                let fps = rx_frames.saturating_sub(last_received_frames);
                let bps = total_bytes.saturating_sub(last_total_bytes);
                last_received_frames = rx_frames;
                last_total_bytes = total_bytes;

                let snapshot = stats.snapshot();
                if crate::native_video::video_benchmark_config().is_some() {
                    info!(fps, stats = %serde_json::to_string(&snapshot).unwrap_or_default(), "video benchmark stats");
                }
                let _ = app.emit("udp-stream-stats", serde_json::json!({
                    "fps": fps,
                    "bytesPerSecond": bps,
                    "stats": snapshot,
                }));
            }
            res = socket.recv_from(&mut buf) => {
                match res {
                    Ok((len, addr)) => {
                        if source_filter
                            .map(|expected| addr.ip() != expected)
                            .unwrap_or(false)
                        {
                            stats.dropped_frames.fetch_add(1, Ordering::Relaxed);
                            continue;
                        }

                        let now = Instant::now();
                        if now.duration_since(last_assembly_sweep) >= FRAME_ASSEMBLY_SWEEP_INTERVAL
                        {
                            drop_stale_in_flight_frames(
                                &mut in_flight_frames,
                                &mut frame_order,
                                &mut pool,
                                &stats,
                                FRAME_ASSEMBLY_TIMEOUT,
                            );
                            last_assembly_sweep = now;
                        }

                        if len < FRAME_HEADER_SIZE {
                            stats.dropped_frames.fetch_add(1, Ordering::Relaxed);
                            continue;
                        }

                        stats.total_bytes.fetch_add(len as u64, Ordering::Relaxed);

                        // Parse header in-place (no allocation)
                        let frame_number = u16::from_be_bytes([buf[0], buf[1]]);
                        let fragment_index = u16::from_be_bytes([buf[2], buf[3]]);
                        let total_frame_size = u32::from_be_bytes([buf[4], buf[5], buf[6], buf[7]]);
                        let payload = &buf[FRAME_HEADER_SIZE..len];

                        if total_frame_size == 0 || total_frame_size > MAX_FRAME_SIZE {
                            stats.dropped_frames.fetch_add(1, Ordering::Relaxed);
                            stats.errors.fetch_add(1, Ordering::Relaxed);
                            continue;
                        }

                        if payload.len() as u32 > total_frame_size {
                            stats.dropped_frames.fetch_add(1, Ordering::Relaxed);
                            stats.errors.fetch_add(1, Ordering::Relaxed);
                            drop_in_flight_frame(
                                &mut in_flight_frames,
                                &mut frame_order,
                                frame_number,
                                &mut pool,
                                &stats,
                            );
                            continue;
                        }

                        // === Fast path: single-packet frame (no assembly needed) ===
                        if fragment_index == 0 && payload.len() as u32 == total_frame_size {
                            stats.assembled_frames.fetch_add(1, Ordering::Relaxed);
                            stats.record_assembly_latency(Duration::ZERO);
                            let mut info = detect_frame_type(payload);
                            info.sequence = frame_number;
                            if output_codec == "h265" && info.r#type == "h265" {
                                let packet =
                                    build_ipc_frame(frame_type_code(&info.r#type), info.is_keyframe, payload);
                                send_prefixed_channel_frame(
                                    &frame_channel,
                                    &stats,
                                    packet,
                                    &info,
                                );
                            } else {
                                // Must copy here since buf is reused
                                send_frame_to_frontend(
                                    &app,
                                    &frame_channel,
                                    &stats,
                                    payload.to_vec(),
                                    info,
                                    &mut decoder,
                                    &output_codec,
                                    &h265_slot,
                                    &output,
                                );
                            }
                            continue;
                        }

                        // === Multi-packet frame assembly ===
                        if !in_flight_frames.contains_key(&frame_number) {
                            if in_flight_frames.len() >= MAX_IN_FLIGHT_FRAMES {
                                if let Some(oldest_frame_number) = frame_order.pop_front() {
                                    drop_in_flight_frame(
                                        &mut in_flight_frames,
                                        &mut frame_order,
                                        oldest_frame_number,
                                        &mut pool,
                                        &stats,
                                    );
                                }
                            }

                            let payload_offset = if output_codec == "h265" {
                                IPC_HEADER_SIZE
                            } else {
                                0
                            };
                            let frame_buf =
                                pool.acquire(payload_offset + total_frame_size as usize);
                            in_flight_frames.insert(
                                frame_number,
                                FrameAssembly::new(
                                    frame_number,
                                    total_frame_size,
                                    frame_buf,
                                    payload_offset,
                                ),
                            );
                            frame_order.push_back(frame_number);
                        }

                        let complete = if let Some(frame) = in_flight_frames.get_mut(&frame_number) {
                            if frame.total_size != total_frame_size {
                                stats.errors.fetch_add(1, Ordering::Relaxed);
                                continue;
                            }

                            frame.write_fragment(fragment_index, payload)
                        } else {
                            continue;
                        };

                        if complete {
                            frame_order.retain(|value| *value != frame_number);

                            if let Some(finished) = in_flight_frames.remove(&frame_number) {
                                stats.assembled_frames.fetch_add(1, Ordering::Relaxed);
                                stats.record_assembly_latency(finished.elapsed());
                                let mut info = detect_frame_type(finished.payload());
                                info.sequence = frame_number;
                                if output_codec == "h265" && info.r#type == "h265" {
                                    let packet =
                                        finished.finalize_prefixed(&ipc_header_for_info(&info));
                                    send_prefixed_channel_frame(
                                        &frame_channel,
                                        &stats,
                                        packet,
                                        &info,
                                    );
                                } else {
                                    let data = finished.finalize();
                                    send_frame_to_frontend(
                                        &app,
                                        &frame_channel,
                                        &stats,
                                        data,
                                        info,
                                        &mut decoder,
                                        &output_codec,
                                        &h265_slot,
                                        &output,
                                    );
                                }
                            }
                        }
                    }
                    Err(e) => {
                        // WouldBlock is expected for non-blocking sockets
                        if e.kind() != std::io::ErrorKind::WouldBlock {
                            error!(error = ?e, "socket read error");
                            stats.errors.fetch_add(1, Ordering::Relaxed);
                            let _ = app.emit("udp-stream-error", serde_json::json!({
                                "kind": "socket",
                                "message": format!("{}", e),
                            }));
                        }
                    }
                }
            }
        }
    }

    while let Some(frame_number) = frame_order.pop_front() {
        if let Some(frame) = in_flight_frames.remove(&frame_number) {
            pool.release(frame.recycle_buffer());
        }
    }

    // Stop the H.265 decode worker (if any) and wait for it to flush.
    if let Some(worker) = &mut h265_worker {
        worker.stop();
    }
    let _ = decoder; // silence unused-mut warning when output_codec=="h265"
}

// ==================== IPC Output ====================
//
// Compact frame protocol over Tauri Channel raw bytes:
//   [type, keyframe, 0, 0, payload...]
//
// Raw IPC avoids base64 encode/decode and avoids Tauri serializing large Vec<u8>
// payloads into huge JS objects.
//
// Compact (4-byte) header for legacy IPC fallback frames.
//   [type: u8] [is_keyframe: u8] [reserved: u16] [payload...]
//
// Type codes:
//   0x00 = jpeg
//   0x01 = h264
//   0x02 = h265
//   0xFF = unknown
//
const FRAME_TYPE_JPEG: u8 = 0x00;
const FRAME_TYPE_H264: u8 = 0x01;
const FRAME_TYPE_H265: u8 = 0x02;
const FRAME_TYPE_UNKNOWN: u8 = 0xFF;
const IPC_HEADER_SIZE: usize = 4;

fn frame_type_code(frame_type: &str) -> u8 {
    match frame_type {
        "jpeg" => FRAME_TYPE_JPEG,
        "h264" => FRAME_TYPE_H264,
        "h265" => FRAME_TYPE_H265,
        _ => FRAME_TYPE_UNKNOWN,
    }
}

fn ipc_header(type_code: u8, is_keyframe: bool) -> [u8; IPC_HEADER_SIZE] {
    [type_code, if is_keyframe { 1 } else { 0 }, 0, 0]
}

fn ipc_header_for_info(info: &FrameInfo) -> [u8; IPC_HEADER_SIZE] {
    ipc_header(frame_type_code(&info.r#type), info.is_keyframe)
}

fn jpeg_dimensions(data: &[u8]) -> Option<(u32, u32)> {
    if data.len() < 4 || data[0] != 0xFF || data[1] != 0xD8 {
        return None;
    }

    let mut idx = 2usize;
    while idx + 4 <= data.len() {
        while idx < data.len() && data[idx] != 0xFF {
            idx += 1;
        }
        while idx < data.len() && data[idx] == 0xFF {
            idx += 1;
        }
        if idx >= data.len() {
            break;
        }

        let marker = data[idx];
        idx += 1;

        if marker == 0xD9 || marker == 0xDA {
            break;
        }
        if marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            continue;
        }
        if idx + 2 > data.len() {
            break;
        }

        let segment_len = u16::from_be_bytes([data[idx], data[idx + 1]]) as usize;
        if segment_len < 2 || idx + segment_len > data.len() {
            break;
        }

        let is_sof = matches!(
            marker,
            0xC0 | 0xC1
                | 0xC2
                | 0xC3
                | 0xC5
                | 0xC6
                | 0xC7
                | 0xC9
                | 0xCA
                | 0xCB
                | 0xCD
                | 0xCE
                | 0xCF
        );
        if is_sof && segment_len >= 7 {
            let height = u16::from_be_bytes([data[idx + 3], data[idx + 4]]) as u32;
            let width = u16::from_be_bytes([data[idx + 5], data[idx + 6]]) as u32;
            if width > 0 && height > 0 {
                return Some((width, height));
            }
            return None;
        }

        idx += segment_len;
    }

    None
}

/// Build `[type, keyframe, 0, 0, payload...]` in one buffer.
fn build_ipc_frame(type_code: u8, is_keyframe: bool, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(IPC_HEADER_SIZE + payload.len());
    out.extend_from_slice(&ipc_header(type_code, is_keyframe));
    out.extend_from_slice(payload);
    out
}

fn send_channel_frame(
    frame_channel: &Channel<InvokeResponseBody>,
    stats: &AtomicStats,
    type_code: u8,
    is_keyframe: bool,
    payload: &[u8],
) {
    let buf = build_ipc_frame(type_code, is_keyframe, payload);
    if let Err(error) = frame_channel.send(InvokeResponseBody::Raw(buf)) {
        warn!(%error, "frame channel send failed");
        stats.errors.fetch_add(1, Ordering::Relaxed);
    }
}

fn send_raw_channel_frame(
    frame_channel: &Channel<InvokeResponseBody>,
    stats: &AtomicStats,
    buf: Vec<u8>,
) {
    if let Err(error) = frame_channel.send(InvokeResponseBody::Raw(buf)) {
        warn!(%error, "frame channel send failed");
        stats.errors.fetch_add(1, Ordering::Relaxed);
    }
}

fn send_prefixed_channel_frame(
    frame_channel: &Channel<InvokeResponseBody>,
    stats: &AtomicStats,
    buf: Vec<u8>,
    info: &FrameInfo,
) {
    stats.received_frames.fetch_add(1, Ordering::Relaxed);
    stats
        .last_frame_time
        .store(info.timestamp, Ordering::Relaxed);
    send_raw_channel_frame(frame_channel, stats, buf);
}

/// Send assembled frame to the frontend via the binary Channel.
/// H.265 output policy:
///   - compressed H.265 is handed off to a bounded background decode queue.
///     On overflow, the queue is dropped and decode resumes from the next keyframe
///     to keep latency bounded without corrupting HEVC references.
#[inline]
#[allow(clippy::too_many_arguments)]
fn send_frame_to_frontend(
    app: &AppHandle,
    frame_channel: &Channel<InvokeResponseBody>,
    stats: &AtomicStats,
    data: Vec<u8>,
    info: FrameInfo,
    decoder: &mut Option<SmartDecoder>,
    output_codec: &str,
    h265_slot: &Arc<(StdMutex<H265DecodeQueue>, Condvar)>,
    output: &StreamOutput,
) {
    if output.auto_detect && info.r#type == "jpeg" && output.mjpeg.get().is_none() {
        if let Err(error) = output.start_mjpeg() {
            let _ = app.emit("udp-stream-error", error);
            return;
        }
        // Wake an idle worker so it releases its native surface for JPEG.
        let (lock, cvar) = &**h265_slot;
        let _guard = lock.lock().unwrap();
        cvar.notify_one();
    }
    if output_codec == "native" && output.mjpeg.get().is_none() && info.r#type != "h265" {
        if stats.errors.fetch_add(1, Ordering::Relaxed) == 0 {
            let _ = app.emit(
                "udp-stream-error",
                "原生硬解需要 H.265 视频；其他格式请选择兼容显示",
            );
        }
        stats.dropped_frames.fetch_add(1, Ordering::Relaxed);
        return;
    }
    if info.r#type == "jpeg" {
        stats.received_frames.fetch_add(1, Ordering::Relaxed);
        stats
            .last_frame_time
            .store(info.timestamp, Ordering::Relaxed);
        stats.set_decoder_backend("mjpeg-passthrough");
        if let Some(server) = output.mjpeg.get() {
            let (width, height) = jpeg_dimensions(&data).unwrap_or((0, 0));
            stats.set_frame_dimensions(width, height, width, height);
            server.broadcaster.publish(data, width, height);
        } else {
            send_channel_frame(
                frame_channel,
                stats,
                FRAME_TYPE_JPEG,
                info.is_keyframe,
                &data,
            );
        }
        let _ = (app, decoder);
        return;
    }

    if info.r#type == "h265" && output_codec != "h265" {
        // Prefer a fresh keyframe when available, but do not clear a contiguous
        // delta-frame queue just because decode is briefly slower than source
        // FPS. Many real robot streams use long GOPs; waiting for the next IDR
        // on every overload looks like "first frame then frozen".
        let (lock, cvar) = &**h265_slot;
        let mut guard = lock.lock().unwrap();
        if guard.needs_keyframe && !info.is_keyframe {
            stats.dropped_frames.fetch_add(1, Ordering::Relaxed);
            stats
                .decode_queue_depth
                .store(guard.frames.len() as u32, Ordering::Relaxed);
            stats
                .decoder_waiting_keyframe
                .store(true, Ordering::Relaxed);
            let _ = (app, frame_channel, decoder);
            return;
        }

        let mut reset_decoder = false;
        let queue_capacity = if guard.warming_up {
            H265_STARTUP_QUEUE_CAPACITY
        } else {
            H265_DECODE_QUEUE_CAPACITY
        };
        if guard.frames.len() >= queue_capacity {
            if info.is_keyframe {
                // A keyframe lets us safely catch up to the freshest picture.
                let dropped_old = guard.frames.len() as u32;
                guard.frames.clear();
                stats
                    .dropped_old_frames
                    .fetch_add(dropped_old, Ordering::Relaxed);
                stats
                    .dropped_frames
                    .fetch_add(dropped_old, Ordering::Relaxed);
                guard.needs_keyframe = false;
                guard.warming_up = true;
                stats
                    .decoder_waiting_keyframe
                    .store(false, Ordering::Relaxed);
                reset_decoder = true;
            } else {
                // Never drop a single delta frame and continue with later
                // deltas: that breaks HEVC references and produces smearing /
                // mosaic artifacts. Once overloaded, discard the stale queue
                // and resume only at the next keyframe.
                let dropped_old = guard.frames.len() as u32;
                guard.frames.clear();
                guard.needs_keyframe = true;
                guard.warming_up = true;
                stats
                    .dropped_old_frames
                    .fetch_add(dropped_old, Ordering::Relaxed);
                stats
                    .dropped_frames
                    .fetch_add(dropped_old.saturating_add(1), Ordering::Relaxed);
                stats.decode_queue_depth.store(0, Ordering::Relaxed);
                stats
                    .decoder_waiting_keyframe
                    .store(true, Ordering::Relaxed);
                let _ = (app, frame_channel, decoder);
                return;
            }
        }

        if guard.needs_keyframe {
            if !info.is_keyframe {
                stats.dropped_frames.fetch_add(1, Ordering::Relaxed);
                stats.decode_queue_depth.store(0, Ordering::Relaxed);
                let _ = (app, frame_channel, decoder);
                return;
            }
            guard.needs_keyframe = false;
            guard.warming_up = true;
            reset_decoder = true;
            stats
                .decoder_waiting_keyframe
                .store(false, Ordering::Relaxed);
        }

        guard.frames.push_back(PendingH265Frame {
            data,
            enqueued_at: Instant::now(),
            is_keyframe: info.is_keyframe,
            reset_decoder,
            sequence: info.sequence,
        });
        stats
            .decode_queue_depth
            .store(guard.frames.len() as u32, Ordering::Relaxed);
        cvar.notify_one();
        let _ = (app, frame_channel, decoder); // silence unused warnings
        return;
    }

    if info.r#type == "h264" || info.r#type == "h265" {
        // Frontend compressed video decoding was removed. If an unsupported
        // compressed frame still reaches this point, drop it instead of
        // forwarding data the renderer cannot decode.
        stats.dropped_frames.fetch_add(1, Ordering::Relaxed);
        let _ = (app, frame_channel, decoder);
        return;
    }

    // Legacy IPC fallback for JPEG/unknown frames only.
    stats.received_frames.fetch_add(1, Ordering::Relaxed);
    stats
        .last_frame_time
        .store(info.timestamp, Ordering::Relaxed);
    send_channel_frame(
        frame_channel,
        stats,
        frame_type_code(&info.r#type),
        info.is_keyframe,
        &data,
    );
}
