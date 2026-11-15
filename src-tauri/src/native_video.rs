//! Native GPU output is optional; ordinary builds keep the MJPEG path.
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};

pub const AVAILABLE: bool = cfg!(all(windows, feature = "native-video"));

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Viewport {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub zoom: f64,
    pub visible: bool,
}
impl Default for Viewport {
    fn default() -> Self {
        Self {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
            zoom: 1.0,
            visible: true,
        }
    }
}
#[derive(Default)]
pub struct NativeVideoState(pub Arc<Mutex<Viewport>>);

#[tauri::command]
pub fn native_video_set_viewport(
    state: tauri::State<'_, NativeVideoState>,
    viewport: Viewport,
) -> Result<(), String> {
    if !(1..=16384).contains(&viewport.width)
        || !(1..=16384).contains(&viewport.height)
        || viewport.x.unsigned_abs() > 32768
        || viewport.y.unsigned_abs() > 32768
        || !viewport.zoom.is_finite()
        || !(1.0..=10.0).contains(&viewport.zoom)
    {
        return Err("Invalid native video viewport".into());
    }
    *state.0.lock().map_err(|e| e.to_string())? = viewport;
    Ok(())
}

#[repr(C)]
#[derive(Default)]
pub struct FrameResult {
    pub frames: u32,
    pub width: u32,
    pub height: u32,
    pub vendor: u32,
    pub sequence: i64,
}

pub struct DecodeError {
    pub message: String,
    pub recoverable: bool,
}
impl From<String> for DecodeError {
    fn from(message: String) -> Self {
        Self {
            message,
            recoverable: false,
        }
    }
}

// Never moved between threads. Only the decoder worker owns the C++ session.
pub struct NativePresenter {
    #[cfg(all(windows, feature = "native-video"))]
    session: *mut std::ffi::c_void,
    viewport: Arc<Mutex<Viewport>>,
    applied: Option<Viewport>,
}

#[cfg(all(windows, feature = "native-video"))]
mod ffi {
    use super::FrameResult;
    use std::ffi::{c_char, c_void};
    extern "C" {
        pub fn bngu_native_create(hwnd: usize, error: *mut c_char, length: usize) -> *mut c_void;
        pub fn bngu_native_destroy(session: *mut c_void);
        pub fn bngu_native_viewport(
            session: *mut c_void,
            x: i32,
            y: i32,
            width: i32,
            height: i32,
            zoom: f64,
            visible: bool,
            error: *mut c_char,
            length: usize,
        ) -> i32;
        pub fn bngu_native_feed(
            session: *mut c_void,
            data: *const u8,
            size: i32,
            sequence: i64,
            reset: bool,
            result: *mut FrameResult,
            error: *mut c_char,
            length: usize,
        ) -> i32;
    }
}

impl NativePresenter {
    pub fn new(hwnd: usize, viewport: Arc<Mutex<Viewport>>) -> Result<Self, String> {
        #[cfg(all(windows, feature = "native-video"))]
        unsafe {
            let mut error = [0i8; 512];
            let session = ffi::bngu_native_create(hwnd, error.as_mut_ptr(), error.len());
            if session.is_null() {
                return Err(std::ffi::CStr::from_ptr(error.as_ptr())
                    .to_string_lossy()
                    .into_owned());
            }
            Ok(Self {
                session,
                viewport,
                applied: None,
            })
        }
        #[cfg(not(all(windows, feature = "native-video")))]
        {
            let _ = (hwnd, viewport);
            Err("此版本未包含原生硬解，请选择兼容显示".into())
        }
    }
    pub fn decode(
        &mut self,
        data: &[u8],
        sequence: u16,
        reset: bool,
    ) -> Result<FrameResult, DecodeError> {
        #[cfg(all(windows, feature = "native-video"))]
        unsafe {
            let mut error = [0i8; 512];
            let viewport = *self.viewport.lock().map_err(|e| e.to_string())?;
            if self.applied != Some(viewport) {
                if ffi::bngu_native_viewport(
                    self.session,
                    viewport.x,
                    viewport.y,
                    viewport.width,
                    viewport.height,
                    viewport.zoom,
                    viewport.visible,
                    error.as_mut_ptr(),
                    error.len(),
                ) != 0
                {
                    return Err(std::ffi::CStr::from_ptr(error.as_ptr())
                        .to_string_lossy()
                        .into_owned()
                        .into());
                }
                self.applied = Some(viewport);
            }
            let mut result = FrameResult::default();
            let size =
                i32::try_from(data.len()).map_err(|_| "HEVC packet too large".to_string())?;
            let rc = ffi::bngu_native_feed(
                self.session,
                data.as_ptr(),
                size,
                i64::from(sequence),
                reset,
                &mut result,
                error.as_mut_ptr(),
                error.len(),
            );
            if rc != 0 {
                return Err(DecodeError {
                    message: std::ffi::CStr::from_ptr(error.as_ptr())
                        .to_string_lossy()
                        .into_owned(),
                    recoverable: rc == -2,
                });
            }
            if result.frames > 0 {
                benchmark_record("native-present-submit", result.sequence, epoch_ms());
            }
            Ok(result)
        }
        #[cfg(not(all(windows, feature = "native-video")))]
        {
            let _ = (data, sequence, reset, &self.viewport, &self.applied);
            Err("Native video unavailable".to_string().into())
        }
    }
}
impl Drop for NativePresenter {
    fn drop(&mut self) {
        #[cfg(all(windows, feature = "native-video"))]
        unsafe {
            ffi::bngu_native_destroy(self.session);
        }
    }
}

// Opt-in local test harness. No changes to saved settings or robot control.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkConfig {
    renderer: String,
    port: u16,
}
#[tauri::command]
pub fn video_benchmark_config() -> Option<BenchmarkConfig> {
    let renderer = std::env::var("BNGU_VIDEO_BENCH_RENDERER").ok()?;
    if !matches!(renderer.as_str(), "native" | "mjpeg") {
        return None;
    }
    Some(BenchmarkConfig {
        renderer,
        port: 3335,
    })
}
pub fn epoch_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
        * 1000.0
}
pub fn benchmark_record(stage: &str, sequence: i64, at_ms: f64) {
    if video_benchmark_config().is_none() || !at_ms.is_finite() {
        return;
    }
    use std::io::Write;
    static LOG: std::sync::OnceLock<Mutex<Option<std::fs::File>>> = std::sync::OnceLock::new();
    let log = LOG.get_or_init(|| {
        Mutex::new(std::env::var_os("BNGU_VIDEO_BENCH_LOG").and_then(|p| {
            std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(p)
                .ok()
        }))
    });
    if let Ok(mut guard) = log.lock() {
        if let Some(file) = guard.as_mut() {
            let _ = writeln!(file, "{stage},{sequence},{at_ms:.3}");
        }
    }
}
#[tauri::command]
pub fn video_benchmark_frame(sequence: i64, at_ms: f64) {
    if let Some(config) = video_benchmark_config() {
        let native = config.renderer == "native";
        if (0..if native { 65536 } else { 300 }).contains(&sequence) {
            benchmark_record(
                if native {
                    "native-browser-ready"
                } else {
                    "mjpeg-browser-ready"
                },
                sequence,
                at_ms,
            );
        }
    }
}
