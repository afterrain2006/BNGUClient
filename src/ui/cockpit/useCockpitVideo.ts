import {
  ref,
  computed,
  nextTick,
  watch,
  type Ref,
  type ComputedRef
} from 'vue'
import { storeToRefs } from 'pinia'
import { useDashboardStore } from '@/state'
import type { UdpConfig, UdpStats, VideoSource } from '@/config/types'
import { VIDEO_CONSTRAINTS } from '@/config/defaults'
import {
  deriveUdpRuntimePhase,
  formatUdpRuntimePhaseLabel,
  resolveUdpSnapshot,
  type UdpRuntimePhase,
  type ValidatedUdpSnapshot
} from '@/communication/udp/udpEndpoint'

export const MIN_ZOOM = 1.0
export const MAX_ZOOM = 10.0
export const ZOOM_STEP = 0.1
export const VIDEO_ZOOM_STORAGE_KEY = 'bnguclient.dashboard.videoZoom'

export type UdpFrameInfoLike = {
  type: string
  isKeyframe: boolean
  width?: number
  height?: number
}

export type UdpFramePayload = BufferSource

export type UdpFramePacket = {
  data: UdpFramePayload
  info: UdpFrameInfoLike
}

export type UdpCodecPreference = 'auto' | 'mjpeg' | 'h264' | 'h265'
export type ActiveUdpCodec = Exclude<UdpCodecPreference, 'auto'>
export type UdpActualFrameType = 'jpeg' | 'h264' | 'h265' | 'unknown'
export type UdpCodecOption = { value: UdpCodecPreference; label: string; disabled?: boolean }

export type DecodeCapabilities = {
  nativeVideoAvailable?: boolean
  nativeDecodeAvailable?: boolean
  gpuDecodeAvailable?: boolean
  backendFfmpegAvailable?: boolean
  internalFfmpegAvailable?: boolean
  strategy?: string
}

export type UdpStatsEventPayload = {
  fps?: number
  bytesPerSecond?: number
  stats?: Partial<UdpStats>
}

export interface CockpitViewportElements {
  videoAreaEl?: HTMLElement | null
  videoEl?: HTMLVideoElement | null
  udpMjpegImageEl?: HTMLImageElement | null
  udpCanvasEl?: HTMLCanvasElement | null
}

export function normalizeVideoZoom(value: number): number {
  if (!Number.isFinite(value)) return MIN_ZOOM
  const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value))
  return Math.round(clamped * 10) / 10
}

export function loadSavedVideoZoom(): number {
  try {
    const saved = globalThis.window?.localStorage?.getItem(VIDEO_ZOOM_STORAGE_KEY)
    return normalizeVideoZoom(saved === null || saved === undefined ? MIN_ZOOM : Number(saved))
  } catch {
    return MIN_ZOOM
  }
}

export function saveVideoZoom(value: number): void {
  try {
    globalThis.window?.localStorage?.setItem(
      VIDEO_ZOOM_STORAGE_KEY,
      normalizeVideoZoom(value).toFixed(1)
    )
  } catch (error) {
    console.warn('[CockpitVideo] Failed to save video zoom:', error)
  }
}

export function formatUdpDecoderBackendLabel(backend: string | undefined): string {
  switch (backend) {
    case 'native-d3d11va':
      return '原生 GPU 硬解'
    case 'internal-ffmpeg':
      return '内置 FFmpeg'
    case 'gpu-ffmpeg':
      return 'GPU FFmpeg'
    case 'cpu-libde265':
      return 'CPU libde265'
    case 'mjpeg-passthrough':
    case 'backend-mjpeg':
      return '后端 MJPEG'
    default:
      return '等待首帧'
  }
}

export function formatUdpCodecModeLabel(
  requestedCodec: UdpCodecPreference,
  effectiveCodec: UdpCodecPreference
): string {
  if (requestedCodec === 'auto') {
    return 'Auto -> Backend MJPEG'
  }
  if (requestedCodec === 'h265' && effectiveCodec === 'mjpeg') {
    return 'H.265 -> Backend MJPEG'
  }
  if (requestedCodec === 'h264' && effectiveCodec === 'mjpeg') {
    return 'H.264 disabled -> Backend MJPEG'
  }
  return effectiveCodec === 'mjpeg' ? 'Backend MJPEG' : effectiveCodec.toUpperCase()
}

function framePayloadToUint8Array(data: UdpFramePayload): Uint8Array {
  if (data instanceof Uint8Array) {
    return data
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data)
  }
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
}

function normalizeUdpFrameType(type: string | null | undefined): UdpActualFrameType | null {
  return type === 'jpeg' || type === 'h264' || type === 'h265' ? type : null
}

function findAnnexBStartCode(
  bytes: Uint8Array,
  from: number
): { index: number; length: number } | null {
  for (let index = from; index <= bytes.length - 3; index += 1) {
    if (bytes[index] !== 0x00 || bytes[index + 1] !== 0x00) {
      continue
    }
    if (bytes[index + 2] === 0x01) {
      return { index, length: 3 }
    }
    if (index + 3 < bytes.length && bytes[index + 2] === 0x00 && bytes[index + 3] === 0x01) {
      return { index, length: 4 }
    }
  }
  return null
}

function nextAnnexBNal(
  bytes: Uint8Array,
  from: number
): { nextOffset: number; nal: Uint8Array } | null {
  const start = findAnnexBStartCode(bytes, from)
  if (!start) {
    return null
  }
  const nalStart = start.index + start.length
  if (nalStart >= bytes.length) {
    return null
  }
  const nextStart = findAnnexBStartCode(bytes, nalStart)
  const nextOffset = nextStart ? nextStart.index : bytes.length
  return {
    nextOffset,
    nal: bytes.subarray(nalStart, nextOffset)
  }
}

function parseH265NalType(nal: Uint8Array): number | null {
  if (nal.length < 2 || (nal[0] & 0x80) !== 0) {
    return null
  }
  const nalType = (nal[0] >> 1) & 0x3f
  const layerId = ((nal[0] & 0x01) << 5) | (nal[1] >> 3)
  const temporalIdPlus1 = nal[1] & 0x07
  return layerId === 0 && temporalIdPlus1 !== 0 && nalType <= 40 ? nalType : null
}

function parseH264NalType(nal: Uint8Array): number | null {
  if (nal.length === 0 || (nal[0] & 0x80) !== 0) {
    return null
  }
  const nalType = nal[0] & 0x1f
  return nalType >= 1 && nalType < 24 ? nalType : null
}

function analyzeAnnexBFrame(
  bytes: Uint8Array
): { codec: 'h264' | 'h265'; isKeyframe: boolean } | null {
  let offset = 0
  let sawH265 = false
  let sawH264 = false
  let h265Keyframe = false
  let h264Keyframe = false

  while (offset < bytes.length) {
    const nextNal = nextAnnexBNal(bytes, offset)
    if (!nextNal) {
      break
    }

    const nalTypeH265 = parseH265NalType(nextNal.nal)
    if (nalTypeH265 !== null) {
      sawH265 = true
      if (
        (nalTypeH265 >= 16 && nalTypeH265 <= 21) ||
        nalTypeH265 === 32 ||
        nalTypeH265 === 33 ||
        nalTypeH265 === 34
      ) {
        h265Keyframe = true
      }
    }

    const nalTypeH264 = parseH264NalType(nextNal.nal)
    if (nalTypeH264 !== null) {
      sawH264 = true
      if (nalTypeH264 === 5 || nalTypeH264 === 7 || nalTypeH264 === 8) {
        h264Keyframe = true
      }
    }

    if (nextNal.nextOffset >= bytes.length) {
      break
    }
    offset = nextNal.nextOffset
  }

  if (sawH265) {
    return { codec: 'h265', isKeyframe: h265Keyframe }
  }
  if (sawH264) {
    return { codec: 'h264', isKeyframe: h264Keyframe }
  }
  return null
}

export function detectUdpFrameType(data: UdpFramePayload): UdpActualFrameType {
  const bytes = framePayloadToUint8Array(data)
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return 'jpeg'
  }
  return analyzeAnnexBFrame(bytes)?.codec ?? 'unknown'
}

function toFiniteNumber(value: unknown, fallback = 0): number {
  const numberValue = Number(value)
  return Number.isFinite(numberValue) ? numberValue : fallback
}

function pickPositiveNumber(value: unknown, fallback = 0): number {
  const numberValue = toFiniteNumber(value, 0)
  return numberValue > 0 ? numberValue : fallback
}

function resolveUdpDecoderBackend(
  nextBackend: unknown,
  previousBackend: string | undefined,
  hasOutput: boolean
): string {
  const backend = typeof nextBackend === 'string' ? nextBackend.trim() : ''
  if (backend && backend !== 'unknown') {
    return backend
  }
  if (previousBackend && previousBackend !== 'unknown') {
    return previousBackend
  }
  return hasOutput ? 'backend-mjpeg' : 'unknown'
}

export function useCockpitVideo() {
  const store = useDashboardStore()
  const {
    videoStatus,
    cameraStatus,
    videoSource,
    videoFilePath,
    selectedCameraId,
    isConnecting,
    wasConnected,
    videoSize,
    udpStreamStatus,
    udpStats
  } = storeToRefs(store)

  const udpConfig = computed<UdpConfig>({
    get: () => store.udpConfig,
    set: (val) => {
      store.udpConfig = val
    }
  })

  // Viewport DOM references
  const videoAreaEl = ref<HTMLElement | null>(null)
  const videoEl = ref<HTMLVideoElement | null>(null)
  const udpMjpegImageEl = ref<HTMLImageElement | null>(null)
  const udpCanvasEl = ref<HTMLCanvasElement | null>(null)
  const cameraDevices = ref<MediaDeviceInfo[]>([])

  // Rendering path flags
  const udpDirectCanvasActive = ref(false)
  const udpBackendMjpegActive = ref(false)
  const udpNativeActive = ref(false)
  const udpMjpegStreamUrl = ref('')
  const activeVideoSource = ref<VideoSource | null>(null)
  const activeUdpSnapshot = ref<ValidatedUdpSnapshot | null>(null)
  const udpLastError = ref('')

  // Video zoom
  const videoZoom = ref(loadSavedVideoZoom())
  const videoZoomText = computed(() => `${videoZoom.value.toFixed(1)}x`)
  const isZoomed = computed(() => videoZoom.value > MIN_ZOOM)

  // Codec options & stats labels
  const codecOptions = computed<UdpCodecOption[]>(() => [
    { value: 'auto', label: '自动检测' },
    { value: 'mjpeg', label: 'MJPEG' },
    { value: 'h264', label: 'H.264（前端解码已移除）', disabled: true },
    { value: 'h265', label: 'H.265（官方图传）' }
  ])

  const udpDecoderBackendLabel = computed(() =>
    formatUdpDecoderBackendLabel(udpStats.value.decoderBackend)
  )
  const udpOutputResolutionLabel = computed(() => {
    const width = udpStats.value.outputWidth ?? 0
    const height = udpStats.value.outputHeight ?? 0
    return width > 0 && height > 0 ? `${width}x${height}` : '等待分辨率'
  })
  const udpCheckTime = ref(Date.now())
  const udpRuntimePhase = computed<UdpRuntimePhase>(() =>
    deriveUdpRuntimePhase({
      udpStreamStatus: udpStreamStatus.value,
      udpStats: udpStats.value,
      videoSize: videoSize.value,
      videoStatus: videoStatus.value,
      nowMs: udpCheckTime.value
    })
  )
  const udpRuntimeLabel = computed(() => formatUdpRuntimePhaseLabel(udpRuntimePhase.value))

  // Internal lifecycle & concurrency state
  let disposed = false
  let operationGeneration = 0
  let activeStreamGeneration = 0
  let localStream: MediaStream | null = null
  let activeFileBlobUrl: string | null = null
  let udpCleanupHandler: (() => void) | null = null
  let udpStatsCleanupHandler: (() => void) | null = null
  let udpErrorCleanup: (() => void) | null = null
  let udpFpsTimer: ReturnType<typeof setInterval> | null = null
  let udpStatsPollTimer: ReturnType<typeof setInterval> | null = null
  let udpFrameCountForFps = 0
  let udpBytesReceived = 0
  let udpFpsStartTime = 0
  let lastUdpStatsSampleAt = 0
  let lastUdpStatsSampleBytes = 0
  let lastUdpStatsSampleFrames = 0
  let udpCanvasCtx: CanvasRenderingContext2D | null = null
  let udpMediaStream: MediaStream | null = null
  let pendingUdpImage: HTMLImageElement | null = null
  let latestUdpRenderFrame: UdpFramePacket | null = null
  let udpRenderPumpRunning = false
  let udpRenderPumpScheduled = false
  let udpRenderPumpAnimation = 0
  let activeUdpCodec: ActiveUdpCodec | null = null
  let lastUdpCodecDecisionReason = ''
  let decodeCapabilitiesPromise: Promise<DecodeCapabilities | null> | null = null
  let hasWarnedUnsupportedH264Selection = false
  let lastCompressedFrameDropLogAt = 0
  const UDP_FRAME_LOG_ENABLED = false

  // Native viewport & benchmark state
  let nativeResizeObserver: ResizeObserver | null = null
  let nativeViewportAnimation = 0
  let benchmarkAnimation = 0
  let benchmarkMode = false
  let benchmarkNativeCleanup: (() => void) | null = null

  function isAttemptActive(generation: number): boolean {
    return !disposed && operationGeneration === generation && activeStreamGeneration === generation
  }

  function requestAnimFrame(cb: FrameRequestCallback): number {
    if (typeof globalThis.requestAnimationFrame === 'function') {
      return globalThis.requestAnimationFrame(cb)
    }
    return Number(setTimeout(() => cb(performance.now()), 16))
  }

  function cancelAnimFrame(id: number): void {
    if (!id) return
    if (typeof globalThis.cancelAnimationFrame === 'function') {
      globalThis.cancelAnimationFrame(id)
    } else {
      clearTimeout(id)
    }
  }

  function toggleNativeDocumentClass(active: boolean): void {
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.classList.toggle('native-video-active', active)
    }
  }

  async function syncNativeViewport(): Promise<void> {
    if (!udpNativeActive.value || !videoAreaEl.value || !globalThis.window?.api?.udpStream?.setNativeViewport) {
      return
    }
    const rect = videoAreaEl.value.getBoundingClientRect()
    const ratio = globalThis.window.devicePixelRatio || 1
    await globalThis.window.api.udpStream.setNativeViewport({
      x: Math.round(rect.x * ratio),
      y: Math.round(rect.y * ratio),
      width: Math.max(1, Math.round(rect.width * ratio)),
      height: Math.max(1, Math.round(rect.height * ratio)),
      zoom: videoZoom.value,
      visible: true
    })
  }

  function scheduleNativeViewport(): void {
    cancelAnimFrame(nativeViewportAnimation)
    if (!udpNativeActive.value) return
    nativeViewportAnimation = requestAnimFrame(() => {
      nativeViewportAnimation = 0
      void syncNativeViewport().catch(console.error)
    })
  }

  watch([udpNativeActive, videoZoom], () => {
    toggleNativeDocumentClass(udpNativeActive.value)
    scheduleNativeViewport()
  })

  watch(
    videoZoom,
    (value) => {
      const normalized = normalizeVideoZoom(value)
      if (normalized !== value) {
        videoZoom.value = normalized
        return
      }
      saveVideoZoom(normalized)
    },
    { immediate: true }
  )

  function forceUnsupportedUdpCodecToMjpeg(reason: 'init' | 'select'): void {
    if (udpConfig.value.codec !== 'h264') {
      return
    }
    udpConfig.value = {
      ...udpConfig.value,
      codec: 'mjpeg'
    }
    if (reason === 'select' && !hasWarnedUnsupportedH264Selection) {
      hasWarnedUnsupportedH264Selection = true
      console.warn('[UDP] H.264 前端解码已移除，已自动切回 MJPEG。')
    }
  }

  watch(
    () => udpConfig.value.renderer,
    (value) => {
      if (!value) udpConfig.value.renderer = 'auto'
    },
    { immediate: true }
  )

  watch(
    () => udpConfig.value.codec,
    (codec, previousCodec) => {
      if (codec === 'h264') {
        forceUnsupportedUdpCodecToMjpeg(previousCodec === undefined ? 'init' : 'select')
      }
    },
    { immediate: true }
  )

  function setVideoZoom(value: number): void {
    videoZoom.value = normalizeVideoZoom(value)
  }

  function zoomIn(): void {
    if (videoZoom.value < MAX_ZOOM) {
      videoZoom.value = normalizeVideoZoom(videoZoom.value + ZOOM_STEP)
      console.log(`[CockpitVideo] 视频放大: ${videoZoomText.value}`)
    }
  }

  function zoomOut(): void {
    if (videoZoom.value > MIN_ZOOM) {
      videoZoom.value = normalizeVideoZoom(videoZoom.value - ZOOM_STEP)
      console.log(`[CockpitVideo] 视频缩小: ${videoZoomText.value}`)
    }
  }

  function resetZoom(): void {
    videoZoom.value = MIN_ZOOM
    console.log('[CockpitVideo] 视频缩放已重置')
  }

  function bindElements(elements: CockpitViewportElements): void {
    if (elements.videoAreaEl !== undefined && elements.videoAreaEl !== videoAreaEl.value) {
      if (nativeResizeObserver && videoAreaEl.value) {
        nativeResizeObserver.unobserve(videoAreaEl.value)
      }
      videoAreaEl.value = elements.videoAreaEl
      if (nativeResizeObserver && videoAreaEl.value) {
        nativeResizeObserver.observe(videoAreaEl.value)
      }
      if (udpNativeActive.value && videoAreaEl.value) {
        scheduleNativeViewport()
      }
    }
    if (elements.videoEl !== undefined) {
      videoEl.value = elements.videoEl
    }
    if (elements.udpMjpegImageEl !== undefined) {
      udpMjpegImageEl.value = elements.udpMjpegImageEl
    }
    if (elements.udpCanvasEl !== undefined) {
      udpCanvasEl.value = elements.udpCanvasEl
    }
  }

  async function startNativeBenchmark(generation: number): Promise<void> {
    if (!globalThis.window?.api?.udpStream?.onBenchmarkNativeFrame) return
    let sequence = -1
    let last = -1
    const unlisten = await globalThis.window.api.udpStream.onBenchmarkNativeFrame((value: number) => {
      if (!isAttemptActive(generation)) return
      sequence = value
    })
    if (!isAttemptActive(generation)) {
      unlisten?.()
      return
    }
    benchmarkNativeCleanup = unlisten
    const sample = () => {
      if (!isAttemptActive(generation) || !benchmarkMode || !udpNativeActive.value) return
      if (sequence >= 0 && sequence !== last) {
        last = sequence
        void globalThis.window.api.udpStream.recordBenchmarkFrame(sequence, Date.now())
      }
      benchmarkAnimation = requestAnimFrame(sample)
    }
    benchmarkAnimation = requestAnimFrame(sample)
  }

  function startMjpegBenchmark(generation: number): void {
    if (typeof document === 'undefined') return
    const canvas = document.createElement('canvas')
    canvas.width = 800
    canvas.height = 1
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    let last = -1
    const sample = () => {
      if (!isAttemptActive(generation) || !benchmarkMode || !udpBackendMjpegActive.value || !ctx) {
        return
      }
      const image = udpMjpegImageEl.value
      if (image?.naturalWidth) {
        ctx.drawImage(image, 0, 0, image.naturalWidth, image.naturalHeight, 0, -32, 1920, 1080)
        const pixels = ctx.getImageData(0, 0, 800, 1).data
        let code = 0
        for (let bit = 0; bit < 16; bit++) {
          const index = (32 + bit * 48 + 24) * 4
          code |= (pixels[index] > 127 ? 1 : 0) << bit
        }
        if ((code & 7) === 5 && (code >> 13) === 2) {
          const sequence = (code >> 3) & 1023
          if (sequence < 300 && sequence !== last) {
            last = sequence
            void globalThis.window?.api?.udpStream?.recordBenchmarkFrame(sequence, Date.now())
          }
        }
      }
      benchmarkAnimation = requestAnimFrame(sample)
    }
    benchmarkAnimation = requestAnimFrame(sample)
  }

  function resetUdpStatsForNewStream(): void {
    udpStats.value = {
      receivedFrames: 0,
      fps: 0,
      bitrate: 0,
      lastFrameTime: 0,
      totalBytes: 0,
      droppedFrames: 0,
      droppedOldFrames: 0,
      errors: 0,
      decodeQueueDepth: 0,
      decoderWaitingKeyframe: false,
      decoderBackend: 'unknown',
      decodedWidth: 0,
      decodedHeight: 0,
      outputWidth: 0,
      outputHeight: 0
    }
    videoSize.value = { width: 0, height: 0 }
    udpFrameCountForFps = 0
    udpBytesReceived = 0
    udpFpsStartTime = performance.now()
    lastUdpStatsSampleAt = 0
    lastUdpStatsSampleBytes = 0
    lastUdpStatsSampleFrames = 0
  }

  function updateUdpOutputDimensions(width: number, height: number): void {
    const normalizedWidth = Math.round(width)
    const normalizedHeight = Math.round(height)
    if (normalizedWidth <= 0 || normalizedHeight <= 0) {
      return
    }
    videoSize.value = { width: normalizedWidth, height: normalizedHeight }
    udpStats.value = {
      ...udpStats.value,
      outputWidth: normalizedWidth,
      outputHeight: normalizedHeight,
      decoderBackend:
        udpStats.value.decoderBackend && udpStats.value.decoderBackend !== 'unknown'
          ? udpStats.value.decoderBackend
          : 'backend-mjpeg'
    }
  }

  function applyUdpStatsPayload(
    payload: UdpStatsEventPayload | null | undefined,
    generation = activeStreamGeneration
  ): void {
    if (!generation || !isAttemptActive(generation)) return
    const backendStats = payload?.stats ?? {}
    const previous = udpStats.value
    const now = performance.now()
    const receivedFrames = Math.max(
      toFiniteNumber(backendStats.receivedFrames, previous.receivedFrames),
      previous.receivedFrames
    )
    const totalBytes = Math.max(
      toFiniteNumber(backendStats.totalBytes, previous.totalBytes ?? 0),
      previous.totalBytes ?? 0
    )
    const outputWidth = pickPositiveNumber(backendStats.outputWidth, previous.outputWidth ?? 0)
    const outputHeight = pickPositiveNumber(backendStats.outputHeight, previous.outputHeight ?? 0)
    const decodedWidth = pickPositiveNumber(backendStats.decodedWidth, previous.decodedWidth ?? 0)
    const decodedHeight = pickPositiveNumber(backendStats.decodedHeight, previous.decodedHeight ?? 0)
    udpCheckTime.value = Date.now()
    const lastFrameTime = pickPositiveNumber(
      backendStats.lastFrameTime,
      receivedFrames > previous.receivedFrames ? udpCheckTime.value : previous.lastFrameTime
    )
    const hasOutput = outputWidth > 0 && outputHeight > 0
    const nextStats: UdpStats = {
      ...previous,
      receivedFrames,
      fps: previous.fps,
      bitrate: previous.bitrate,
      lastFrameTime,
      totalBytes,
      droppedFrames: toFiniteNumber(backendStats.droppedFrames, previous.droppedFrames ?? 0),
      droppedOldFrames: toFiniteNumber(backendStats.droppedOldFrames, previous.droppedOldFrames ?? 0),
      errors: toFiniteNumber(backendStats.errors, previous.errors ?? 0),
      decodeQueueDepth: toFiniteNumber(backendStats.decodeQueueDepth, previous.decodeQueueDepth ?? 0),
      decoderWaitingKeyframe: Boolean(
        backendStats.decoderWaitingKeyframe ?? previous.decoderWaitingKeyframe ?? false
      ),
      decoderBackend: resolveUdpDecoderBackend(
        backendStats.decoderBackend,
        previous.decoderBackend,
        hasOutput
      ),
      decodedWidth,
      decodedHeight,
      outputWidth,
      outputHeight
    }

    const eventFps = Number(payload?.fps)
    if (Number.isFinite(eventFps)) {
      nextStats.fps = Math.max(0, Math.round(eventFps))
    }

    const eventBytesPerSecond = Number(payload?.bytesPerSecond)
    if (Number.isFinite(eventBytesPerSecond)) {
      nextStats.bitrate = Math.max(0, Math.round(eventBytesPerSecond * 8))
    } else if (lastUdpStatsSampleAt > 0) {
      const elapsedSeconds = (now - lastUdpStatsSampleAt) / 1000
      if (elapsedSeconds > 0.25) {
        nextStats.fps = Math.max(
          0,
          Math.round((receivedFrames - lastUdpStatsSampleFrames) / elapsedSeconds)
        )
        nextStats.bitrate = Math.max(
          0,
          Math.round(((totalBytes - lastUdpStatsSampleBytes) * 8) / elapsedSeconds)
        )
      }
    }

    lastUdpStatsSampleAt = now
    lastUdpStatsSampleBytes = totalBytes
    lastUdpStatsSampleFrames = receivedFrames
    udpStats.value = nextStats

    if (hasOutput) {
      videoSize.value = { width: outputWidth, height: outputHeight }
      if (udpNativeActive.value) videoStatus.value = ''
    }
  }

  async function pollUdpBackendStatus(generation: number): Promise<void> {
    // Keep aging the last frame even when the backend stops emitting stats.
    if (!isAttemptActive(generation)) return
    udpCheckTime.value = Date.now()
    if (
      udpStreamStatus.value !== 'connected' ||
      !globalThis.window?.api?.udpStream?.getStatus
    ) {
      return
    }
    try {
      const status = await globalThis.window.api.udpStream.getStatus()
      if (!isAttemptActive(generation)) return
      if (status?.running === false) {
        udpLastError.value = 'UDP 接收已停止，请在连接向导第 4 步重新启动'
        videoStatus.value = udpLastError.value
        udpStreamStatus.value = 'error'
        stopUdpStatsPoller()
        return
      }
      if (status?.stats) {
        applyUdpStatsPayload({ stats: status.stats }, generation)
      }
    } catch (error) {
      console.warn('[UDP] 查询后端统计失败:', error)
    }
  }

  function startUdpStatsPoller(generation: number): void {
    stopUdpStatsPoller()
    udpStatsPollTimer = setInterval(() => {
      void pollUdpBackendStatus(generation)
    }, 1000)
    void pollUdpBackendStatus(generation)
  }

  function stopUdpStatsPoller(): void {
    if (udpStatsPollTimer) {
      clearInterval(udpStatsPollTimer)
      udpStatsPollTimer = null
    }
  }

  async function getDecodeCapabilities(): Promise<DecodeCapabilities | null> {
    if (!decodeCapabilitiesPromise) {
      decodeCapabilitiesPromise = (async () => {
        try {
          const api = globalThis.window?.api?.udpStream
          if (!api?.getDecodeCapabilities) {
            return null
          }
          return (await api.getDecodeCapabilities()) as DecodeCapabilities
        } catch (error) {
          console.warn('[UDP] Decode capability query failed:', error)
          return null
        }
      })()
    }
    return decodeCapabilitiesPromise
  }

  async function hasBackendH265Decode(): Promise<boolean> {
    const capabilities = await getDecodeCapabilities()
    return Boolean(
      capabilities?.internalFfmpegAvailable ||
        capabilities?.backendFfmpegAvailable ||
        capabilities?.gpuDecodeAvailable
    )
  }

  async function resolveUdpCodecPreference(
    requestedCodec: UdpCodecPreference
  ): Promise<UdpCodecPreference> {
    if (requestedCodec === 'h264') {
      lastUdpCodecDecisionReason = 'H.264 frontend decode removed; forcing backend MJPEG mode'
      console.warn(`[UDP] ${lastUdpCodecDecisionReason}`)
      return 'mjpeg'
    }
    if (requestedCodec === 'h265') {
      const backendReady = await hasBackendH265Decode()
      lastUdpCodecDecisionReason = backendReady
        ? 'H.265 uses backend decoder and MJPEG renderer'
        : 'H.265 requested but backend decoder availability is unknown; using MJPEG renderer'
      console.log(`[UDP] ${lastUdpCodecDecisionReason}`)
      return 'mjpeg'
    }
    if (requestedCodec === 'auto') {
      const backendReady = await hasBackendH265Decode()
      lastUdpCodecDecisionReason = backendReady
        ? 'auto uses backend MJPEG renderer; backend H.265 decoder available'
        : 'auto uses backend MJPEG renderer'
      console.log(`[UDP] ${lastUdpCodecDecisionReason}`)
      return 'mjpeg'
    }
    lastUdpCodecDecisionReason = `manual codec selection: ${requestedCodec}`
    return 'mjpeg'
  }

  function shouldRenderViaLatestFrameQueue(frame: UdpFramePacket): boolean {
    if (activeUdpCodec === 'mjpeg') {
      return true
    }
    if (activeUdpCodec === 'h264' || activeUdpCodec === 'h265') {
      return false
    }
    if (frame.info.type && frame.info.type !== 'unknown') {
      return frame.info.type !== 'h264' && frame.info.type !== 'h265'
    }
    const frameType =
      frame.info.type && frame.info.type !== 'unknown'
        ? frame.info.type
        : detectUdpFrameType(frame.data)
    return frameType !== 'h264' && frameType !== 'h265'
  }

  function enqueueUdpRenderFrame(frame: UdpFramePacket, generation: number): void {
    if (!isAttemptActive(generation)) return
    if (latestUdpRenderFrame) {
      udpStats.value.droppedOldFrames = (udpStats.value.droppedOldFrames ?? 0) + 1
    }
    latestUdpRenderFrame = frame
    if (udpRenderPumpScheduled) {
      return
    }
    udpRenderPumpScheduled = true
    udpRenderPumpAnimation = requestAnimFrame(() => {
      udpRenderPumpAnimation = 0
      udpRenderPumpScheduled = false
      if (!isAttemptActive(generation)) {
        latestUdpRenderFrame = null
        return
      }
      void drainLatestUdpRenderFrame(generation)
    })
  }

  async function drainLatestUdpRenderFrame(generation: number): Promise<void> {
    if (udpRenderPumpRunning || !isAttemptActive(generation)) {
      return
    }
    udpRenderPumpRunning = true
    try {
      while (latestUdpRenderFrame && isAttemptActive(generation)) {
        const frame = latestUdpRenderFrame
        latestUdpRenderFrame = null
        await processReceivedFrame(frame.data, frame.info, generation)
      }
    } finally {
      udpRenderPumpRunning = false
      if (latestUdpRenderFrame && isAttemptActive(generation)) {
        enqueueUdpRenderFrame(latestUdpRenderFrame, generation)
      }
    }
  }

  function warnDroppedCompressedUdpFrame(frameType: UdpActualFrameType): void {
    const now = performance.now()
    if (now - lastCompressedFrameDropLogAt < 1000) {
      return
    }
    lastCompressedFrameDropLogAt = now
    console.warn(
      `[UDP] 前端压缩视频解码已移除，丢弃 ${frameType.toUpperCase()} 帧；请使用后端 MJPEG 输出。`
    )
  }

  function ensureUdp2dContext(): CanvasRenderingContext2D | null {
    if (!udpCanvasEl.value) return null
    if (udpCanvasCtx) return udpCanvasCtx
    udpCanvasCtx = udpCanvasEl.value.getContext('2d', {
      alpha: false,
      desynchronized: true
    })
    return udpCanvasCtx
  }

  function ensureUdpCanvasSize(width: number, height: number): void {
    if (!udpCanvasEl.value) return
    const canvas = udpCanvasEl.value
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
      videoSize.value = { width, height }
      console.log('[MJPEG] canvas 尺寸更新:', width, 'x', height)
    }
    if (!udpDirectCanvasActive.value) {
      udpDirectCanvasActive.value = true
      if (videoEl.value?.srcObject) {
        videoEl.value.srcObject = null
      }
      videoStatus.value = ''
    }
  }

  function drawMjpegSource(source: CanvasImageSource, width: number, height: number): void {
    const ctx = ensureUdp2dContext()
    if (!udpCanvasEl.value || !ctx) return
    ensureUdpCanvasSize(width, height)
    ctx.drawImage(source, 0, 0, width, height)
  }

  function handleMjpegStreamLoad(event: Event): void {
    if (!activeStreamGeneration || !udpBackendMjpegActive.value) return
    const img = event.target as HTMLImageElement | null
    if (img?.naturalWidth && img?.naturalHeight) {
      if (!udpStats.value.lastFrameTime) udpStats.value.lastFrameTime = Date.now()
      updateUdpOutputDimensions(img.naturalWidth, img.naturalHeight)
    }
    videoStatus.value = ''
  }

  async function renderMjpegFrameAsync(
    frameData: UdpFramePayload,
    generation: number
  ): Promise<void> {
    if (!isAttemptActive(generation) || !udpCanvasEl.value || !videoEl.value) return

    const blob = new Blob([frameData], { type: 'image/jpeg' })

    if (typeof globalThis.createImageBitmap === 'function') {
      try {
        const bitmap = await globalThis.createImageBitmap(blob)
        try {
          if (isAttemptActive(generation)) {
            drawMjpegSource(bitmap, bitmap.width, bitmap.height)
          }
        } finally {
          bitmap.close()
        }
        return
      } catch (error) {
        console.warn('[MJPEG] createImageBitmap failed, falling back to Image:', error)
      }
    }

    if (!pendingUdpImage || !isAttemptActive(generation)) return

    const img = pendingUdpImage
    const url = URL.createObjectURL(blob)

    await new Promise<void>((resolve) => {
      img.onload = () => {
        if (isAttemptActive(generation)) {
          drawMjpegSource(img, img.width, img.height)
        }
        URL.revokeObjectURL(url)
        resolve()
      }
      img.onerror = () => {
        URL.revokeObjectURL(url)
        console.warn('[MJPEG] Invalid frame data')
        resolve()
      }
      img.src = url
    })
  }

  async function decodeMjpegFrame(
    frameData: UdpFramePayload,
    generation: number
  ): Promise<void> {
    await renderMjpegFrameAsync(frameData, generation)
  }

  function processReceivedFrame(
    data: UdpFramePayload,
    frameInfo: UdpFrameInfoLike,
    generation: number
  ): Promise<void> | void {
    if (!isAttemptActive(generation)) return
    const frameTypeFromHeader = normalizeUdpFrameType(frameInfo.type)
    let actualFrameType: UdpActualFrameType = frameTypeFromHeader ?? 'unknown'

    if (!frameTypeFromHeader) {
      const bytes = framePayloadToUint8Array(data)
      if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
        actualFrameType = 'jpeg'
      } else {
        const detectedFrame = analyzeAnnexBFrame(bytes)
        actualFrameType = detectedFrame?.codec ?? normalizeUdpFrameType(frameInfo.type) ?? 'unknown'
      }
    }

    const codecType = activeUdpCodec ?? udpConfig.value.codec

    if (UDP_FRAME_LOG_ENABLED) {
      console.log(
        `[UDP] 处理帧: 实际=${actualFrameType}, 使用=${codecType}, 大小=${data.byteLength}, 关键帧=${frameInfo.isKeyframe}`
      )
    }

    if (actualFrameType === 'jpeg') {
      return decodeMjpegFrame(data, generation)
    }
    if (actualFrameType === 'h264' || actualFrameType === 'h265') {
      warnDroppedCompressedUdpFrame(actualFrameType)
      return
    }
    return decodeMjpegFrame(data, generation)
  }

  function clearLocalMediaResources(): void {
    if (localStream) {
      localStream.getTracks().forEach((track) => {
        track.stop()
        console.log(`[CockpitVideo] 停止媒体轨道: ${track.kind}`)
      })
      localStream = null
    }
    if (activeFileBlobUrl) {
      URL.revokeObjectURL(activeFileBlobUrl)
      activeFileBlobUrl = null
    }
    if (videoEl.value) {
      const video = videoEl.value
      video.srcObject = null
      video.src = ''
      video.poster = ''
    }
  }

  function clearUdpTimersAndListeners(): void {
    cancelAnimFrame(benchmarkAnimation)
    benchmarkAnimation = 0
    cancelAnimFrame(nativeViewportAnimation)
    nativeViewportAnimation = 0
    cancelAnimFrame(udpRenderPumpAnimation)
    udpRenderPumpAnimation = 0

    benchmarkNativeCleanup?.()
    benchmarkNativeCleanup = null
    stopUdpStatsPoller()

    if (udpFpsTimer) {
      clearInterval(udpFpsTimer)
      udpFpsTimer = null
    }

    if (udpCleanupHandler) {
      udpCleanupHandler()
      udpCleanupHandler = null
    }

    if (udpStatsCleanupHandler) {
      udpStatsCleanupHandler()
      udpStatsCleanupHandler = null
    }

    if (udpMediaStream) {
      udpMediaStream.getTracks().forEach((track) => track.stop())
      udpMediaStream = null
    }

    udpCanvasCtx = null
    pendingUdpImage = null
    latestUdpRenderFrame = null
    udpRenderPumpRunning = false
    udpRenderPumpScheduled = false
    activeUdpCodec = null
    udpDirectCanvasActive.value = false
    udpBackendMjpegActive.value = false
    udpNativeActive.value = false
    udpMjpegStreamUrl.value = ''
    toggleNativeDocumentClass(false)
  }

  /**
   * 停止 UDP 视频流接收（可作为内部切源前清理或独立停止调用）
   */
  async function stopUdpStream(options: { preserveGeneration?: boolean } = {}): Promise<void> {
    if (!options.preserveGeneration) {
      operationGeneration += 1
      activeStreamGeneration = 0
      isConnecting.value = false
      wasConnected.value = false
      activeVideoSource.value = null
      activeUdpSnapshot.value = null
      cameraStatus.value = '未连接'
      videoStatus.value = ''
      udpLastError.value = ''
      resetUdpStatsForNewStream()
    }

    clearUdpTimersAndListeners()
    udpStreamStatus.value = 'disconnected'
    if (videoEl.value) videoEl.value.srcObject = null

    if (globalThis.window?.api?.udpStream) {
      try {
        await globalThis.window.api.udpStream.stop()
      } catch (error) {
        console.error('[UDP] 停止失败:', error)
      }
    }

    console.log('[UDP] 视频流接收已停止')
  }

  /**
   * 清理所有当前视频流、监听、计时器、画布任务和媒体轨道
   */
  async function cleanup(options: {
    preserveGeneration?: boolean
    preserveWasConnected?: boolean
  } = {}): Promise<void> {
    if (!options.preserveGeneration) {
      operationGeneration += 1
      activeStreamGeneration = 0
      isConnecting.value = false
    }

    const hadUdpActivity =
      Boolean(udpCleanupHandler) ||
      Boolean(udpStatsCleanupHandler) ||
      Boolean(udpFpsTimer) ||
      Boolean(udpStatsPollTimer) ||
      Boolean(udpMediaStream) ||
      udpBackendMjpegActive.value ||
      udpNativeActive.value ||
      udpDirectCanvasActive.value ||
      udpStreamStatus.value === 'connected' ||
      udpStreamStatus.value === 'connecting' ||
      activeVideoSource.value === 'udp'

    clearLocalMediaResources()
    clearUdpTimersAndListeners()
    // Finish local cleanup before awaiting IPC. A new stream may start during stop().
    udpStreamStatus.value = 'disconnected'
    activeVideoSource.value = null
    activeUdpSnapshot.value = null
    if (hadUdpActivity) resetUdpStatsForNewStream()
    if (!options.preserveWasConnected) {
      wasConnected.value = false
      cameraStatus.value = '未连接'
    }

    if (hadUdpActivity && globalThis.window?.api?.udpStream) {
      try {
        await globalThis.window.api.udpStream.stop()
      } catch (error) {
        console.error('[UDP] 停止失败:', error)
      }
    }

    console.log('[CockpitVideo] 视频资源已清理')
  }

  async function stop(): Promise<void> {
    await cleanup({ preserveGeneration: false, preserveWasConnected: false })
  }

  async function startUdpStream(
    existingGeneration?: number,
    explicitSnapshot?: ValidatedUdpSnapshot
  ): Promise<void> {
    const generation = existingGeneration ?? ++operationGeneration
    activeStreamGeneration = generation

    const resolvedSnapshot = explicitSnapshot
      ? { ok: true as const, snapshot: Object.freeze({ ...explicitSnapshot }) }
      : resolveUdpSnapshot(udpConfig.value)

    if (!resolvedSnapshot.ok) {
      udpLastError.value = resolvedSnapshot.error
      udpStreamStatus.value = 'error'
      videoStatus.value = `UDP 参数错误: ${resolvedSnapshot.error}`
      activeStreamGeneration = 0
      return
    }

    const snapshot = resolvedSnapshot.snapshot

    if (!globalThis.window?.api?.udpStream) {
      console.error('[UDP] UDP API 不可用')
      udpLastError.value = 'UDP 功能不可用'
      udpStreamStatus.value = 'error'
      videoStatus.value = 'UDP 功能不可用'
      return
    }

    if (!udpCanvasEl.value || !videoEl.value) {
      console.error('[UDP] Canvas 或 Video 元素未找到')
      udpLastError.value = 'UI 元素未就绪'
      udpStreamStatus.value = 'error'
      videoStatus.value = 'UI 元素未就绪'
      return
    }

    let localFrameCleanup: (() => void) | null = null
    let localStatsCleanup: (() => void) | null = null

    try {
      await cleanup({ preserveGeneration: true, preserveWasConnected: true })
      if (!isAttemptActive(generation)) return

      udpLastError.value = ''
      activeUdpSnapshot.value = snapshot
      resetUdpStatsForNewStream()
      udpStreamStatus.value = 'connecting'

      const requestedUdpCodec = snapshot.codec as UdpCodecPreference
      console.log(`[UDP] Requested codec mode: ${requestedUdpCodec}`)
      const effectiveUdpCodec = await resolveUdpCodecPreference(requestedUdpCodec)
      if (!isAttemptActive(generation)) return

      activeUdpCodec = effectiveUdpCodec as ActiveUdpCodec
      const preference = snapshot.renderer
      const capabilities = await getDecodeCapabilities()
      if (!isAttemptActive(generation)) return

      const renderer =
        preference === 'auto'
          ? requestedUdpCodec !== 'mjpeg' && capabilities?.nativeVideoAvailable
            ? 'native'
            : 'mjpeg'
          : preference
      if (renderer === 'native' && !capabilities?.nativeVideoAvailable) {
        throw new Error('此版本未包含原生硬解，请选择兼容显示')
      }
      if (renderer === 'native' && requestedUdpCodec === 'mjpeg') {
        throw new Error('原生硬解需要 H.265 视频；MJPEG 视频请选择兼容显示')
      }

      udpNativeActive.value = renderer === 'native'
      if (udpNativeActive.value) {
        await nextTick()
        if (!isAttemptActive(generation)) {
          udpNativeActive.value = false
          return
        }
        await syncNativeViewport()
        if (!isAttemptActive(generation)) {
          udpNativeActive.value = false
          return
        }
      }
      if (benchmarkMode && renderer === 'native') {
        await startNativeBenchmark(generation)
        if (!isAttemptActive(generation)) return
      }

      videoStatus.value = '正在初始化视频流...'

      if (effectiveUdpCodec === 'mjpeg') {
        udpCanvasCtx = null
        console.log('[UDP] Backend MJPEG stream renderer selected')
      } else {
        udpCanvasCtx = udpCanvasEl.value.getContext('2d', {
          alpha: false,
          desynchronized: true
        })
        if (!udpCanvasCtx) {
          throw new Error('无法创建 Canvas 2D 上下文')
        }
      }

      pendingUdpImage = null
      videoStatus.value = '正在启动 UDP 接收...'

      if (!globalThis.window.api.udpStream.onFrame) {
        throw new Error('UDP frame listener is unavailable')
      }

      localFrameCleanup = await globalThis.window.api.udpStream.onFrame(
        (frameData: { data: UdpFramePayload; info: UdpFrameInfoLike }) => {
          if (!isAttemptActive(generation)) return
          udpStats.value.receivedFrames++
          udpStats.value.lastFrameTime = Date.now()
          udpFrameCountForFps++
          udpBytesReceived += frameData.data.byteLength

          if (shouldRenderViaLatestFrameQueue(frameData)) {
            enqueueUdpRenderFrame(frameData, generation)
          } else {
            void processReceivedFrame(frameData.data, frameData.info, generation)
          }
        }
      )

      if (!isAttemptActive(generation)) {
        localFrameCleanup?.()
        return
      }
      udpCleanupHandler = localFrameCleanup

      if (effectiveUdpCodec === 'mjpeg' && globalThis.window.api.udpStream.onStats) {
        localStatsCleanup = globalThis.window.api.udpStream.onStats(
          (payload: UdpStatsEventPayload) => {
            if (!isAttemptActive(generation)) return
            applyUdpStatsPayload(payload, generation)
          }
        )
        if (!isAttemptActive(generation)) {
          localStatsCleanup?.()
          return
        }
        udpStatsCleanupHandler = localStatsCleanup
      }

      const result = await globalThis.window.api.udpStream.start({
        host: snapshot.host,
        sourceHost: snapshot.sourceHost,
        port: snapshot.port,
        bufferSize: snapshot.bufferSize,
        codec: effectiveUdpCodec,
        requestedCodec: requestedUdpCodec,
        codecDecisionReason:
          renderer === 'native'
            ? 'H.265 decoded and presented on D3D11 GPU surfaces'
            : lastUdpCodecDecisionReason,
        renderer
      })

      // Guard against stale start resolving after stop() or source switch
      if (!isAttemptActive(generation)) {
        localFrameCleanup?.()
        localStatsCleanup?.()
        if (activeStreamGeneration === 0) {
          try {
            await globalThis.window.api.udpStream.stop()
          } catch {
            // ignore stop failure on stale attempt
          }
        }
        return
      }

      const udpStartSuccess = typeof result === 'boolean' ? result : Boolean(result?.success)
      const udpStartError =
        result && typeof result === 'object' && 'error' in result ? result.error : undefined

      if (udpStartSuccess) {
        activeVideoSource.value = 'udp'
        udpStreamStatus.value = 'connected'
        const codecLabel = formatUdpCodecModeLabel(requestedUdpCodec, effectiveUdpCodec)
        const mjpegStreamUrl =
          result && typeof result === 'object' && 'mjpegStreamUrl' in result
            ? String((result as { mjpegStreamUrl?: unknown }).mjpegStreamUrl || '')
            : ''
        if (renderer === 'mjpeg') {
          if (!mjpegStreamUrl) {
            throw new Error('Backend MJPEG stream URL missing')
          }
          udpMjpegStreamUrl.value = `${mjpegStreamUrl}${
            mjpegStreamUrl.includes('?') ? '&' : '?'
          }t=${Date.now()}`
          udpBackendMjpegActive.value = true
          udpDirectCanvasActive.value = false
          if (benchmarkMode) startMjpegBenchmark(generation)
        }
        cameraStatus.value = `UDP [${
          renderer === 'native' ? '原生硬解' : '兼容显示'
        }] (${snapshot.port})`
        videoStatus.value = '等待首帧...'
        wasConnected.value = true
        if (effectiveUdpCodec === 'mjpeg') {
          startUdpStatsPoller(generation)
        }
        console.log(
          `[UDP] Negotiated codec mode: requested=${requestedUdpCodec}, effective=${effectiveUdpCodec}, renderer=${renderer}`
        )

        if (effectiveUdpCodec !== 'mjpeg') {
          udpFpsTimer = setInterval(() => {
            if (!isAttemptActive(generation)) return
            const now = performance.now()
            const elapsed = (now - udpFpsStartTime) / 1000
            if (elapsed > 0) {
              udpStats.value.fps = Math.round(udpFrameCountForFps / elapsed)
              udpStats.value.bitrate = Math.round((udpBytesReceived * 8) / elapsed)
            }
            udpFrameCountForFps = 0
            udpBytesReceived = 0
            udpFpsStartTime = now
          }, 1000)
        }

        console.log(`[UDP] Video pipeline started (${codecLabel})`)
      } else {
        await stopUdpStream({ preserveGeneration: true })
        if (!isAttemptActive(generation)) return
        activeStreamGeneration = 0
        activeUdpSnapshot.value = null
        wasConnected.value = false
        udpStreamStatus.value = 'error'
        udpLastError.value = String(udpStartError || '未知错误')
        videoStatus.value = `UDP 启动失败: ${udpLastError.value}`
        console.error('[UDP] 启动失败:', udpStartError || result)
      }
    } catch (error) {
      if (!isAttemptActive(generation)) {
        localFrameCleanup?.()
        localStatsCleanup?.()
        return
      }
      await stopUdpStream({ preserveGeneration: true })
      if (!isAttemptActive(generation)) return
      activeStreamGeneration = 0
      activeUdpSnapshot.value = null
      wasConnected.value = false
      udpStreamStatus.value = 'error'
      udpLastError.value = error instanceof Error ? error.message : String(error || '未知错误')
      videoStatus.value = `UDP 错误: ${udpLastError.value}`
      console.error('[UDP] 启动异常:', error)
    }
  }

  async function loadCameraDevices(): Promise<void> {
    try {
      if (!globalThis.navigator?.mediaDevices?.enumerateDevices) {
        cameraDevices.value = []
        return
      }
      const devices = await globalThis.navigator.mediaDevices.enumerateDevices()
      cameraDevices.value = devices.filter((d) => d.kind === 'videoinput')

      if (cameraDevices.value.length > 0 && !selectedCameraId.value) {
        const virtualKeywords = ['virtual', 'obs', 'eshare', 'snap camera']
        const physicalCamera = cameraDevices.value.find(
          (d) => !virtualKeywords.some((keyword) => d.label.toLowerCase().includes(keyword))
        )
        selectedCameraId.value = physicalCamera?.deviceId || cameraDevices.value[0].deviceId
      }

      console.log(
        `[CockpitVideo] 加载摄像头设备: 共 ${cameraDevices.value.length} 个`,
        cameraDevices.value.map((d) => ({ id: d.deviceId.slice(0, 12), label: d.label }))
      )
    } catch (error) {
      console.error('[CockpitVideo] 加载摄像头设备失败:', error)
      cameraDevices.value = []
    }
  }

  async function getMediaStream(): Promise<MediaStream> {
    if (videoSource.value !== 'camera') {
      throw new Error('仅摄像头模式支持设备采集')
    }

    videoStatus.value = '请求摄像头权限...'

    const constraints: MediaStreamConstraints = {
      video: {
        deviceId: selectedCameraId.value ? { exact: selectedCameraId.value } : undefined,
        ...VIDEO_CONSTRAINTS
      },
      audio: false
    }

    console.log('[CockpitVideo] getUserMedia 约束:', constraints)
    const stream = await globalThis.navigator.mediaDevices.getUserMedia(constraints)

    const videoTrack = stream.getVideoTracks()[0]
    if (videoTrack) {
      const settings = videoTrack.getSettings()
      console.log('[CockpitVideo] 摄像头设置:', {
        label: videoTrack.label,
        width: settings.width,
        height: settings.height,
        deviceId: settings.deviceId
      })
    }

    return stream
  }

  async function connectCamera(existingGeneration?: number): Promise<void> {
    const generation = existingGeneration ?? ++operationGeneration
    activeStreamGeneration = generation

    await cleanup({ preserveGeneration: true, preserveWasConnected: true })
    if (!isAttemptActive(generation)) return

    videoStatus.value = '请授权摄像头访问...'
    await new Promise<void>((resolve) => requestAnimFrame(() => resolve()))
    if (!isAttemptActive(generation)) return

    console.log('[CockpitVideo] 请求摄像头权限...')
    const stream = await getMediaStream()
    if (!isAttemptActive(generation)) {
      stream.getTracks().forEach((track) => track.stop())
      return
    }

    localStream = stream
    console.log('[CockpitVideo] 摄像头流获取成功, tracks:', localStream.getTracks().length)

    if (videoEl.value) {
      videoEl.value.srcObject = localStream
      activeVideoSource.value = 'camera'
      videoStatus.value = ''
      cameraStatus.value = '摄像头 (直连)'
      wasConnected.value = true
      console.log('[CockpitVideo] 摄像头直连成功')
    }
  }

  async function startVideoFile(existingGeneration?: number): Promise<void> {
    const generation = existingGeneration ?? ++operationGeneration
    activeStreamGeneration = generation

    if (!videoEl.value) {
      throw new Error('Video 元素未找到')
    }

    await cleanup({ preserveGeneration: true, preserveWasConnected: true })
    if (!isAttemptActive(generation)) return

    console.log('[CockpitVideo] 加载视频文件:', videoFilePath.value)
    videoStatus.value = '加载视频文件...'

    try {
      const arrayBuffer = await globalThis.window.api.readVideoFile(videoFilePath.value)
      if (!isAttemptActive(generation)) return

      const blob = new Blob([arrayBuffer], { type: 'video/mp4' })
      const blobUrl = URL.createObjectURL(blob)

      if (!isAttemptActive(generation) || !videoEl.value) {
        URL.revokeObjectURL(blobUrl)
        return
      }

      activeFileBlobUrl = blobUrl
      console.log(
        '[CockpitVideo] Blob URL 已创建，大小:',
        (arrayBuffer.byteLength / 1024 / 1024).toFixed(2),
        'MB'
      )

      const video = videoEl.value
      video.srcObject = null
      video.src = blobUrl
      video.loop = true

      await video.play()
      if (!isAttemptActive(generation)) {
        if (activeFileBlobUrl === blobUrl) {
          URL.revokeObjectURL(blobUrl)
          activeFileBlobUrl = null
        }
        video.src = ''
        return
      }

      activeVideoSource.value = 'file'
      videoStatus.value = ''
      cameraStatus.value = '视频文件播放中'
      wasConnected.value = true
      console.log('[CockpitVideo] 视频文件播放成功')
    } catch (error) {
      if (!isAttemptActive(generation)) return
      console.error('[CockpitVideo] 加载视频失败:', error)
      videoStatus.value = `加载失败: ${error instanceof Error ? error.message : '未知错误'}`
      cameraStatus.value = '错误'
      throw error
    }
  }

  async function connect(options: { udpSnapshot?: ValidatedUdpSnapshot } = {}): Promise<void> {
    const generation = ++operationGeneration
    activeStreamGeneration = generation
    isConnecting.value = true

    try {
      await Promise.resolve()
      if (!isAttemptActive(generation)) return

      const targetSource = videoSource.value
      if (targetSource === 'file') {
        await startVideoFile(generation)
        return
      }
      if (targetSource === 'udp') {
        await startUdpStream(generation, options.udpSnapshot)
        return
      }
      await connectCamera(generation)
    } catch (error) {
      if (!isAttemptActive(generation)) return
      console.error('[CockpitVideo] 连接失败:', error)
      videoStatus.value = `错误: ${error instanceof Error ? error.message : '未知错误'}`
      cameraStatus.value = '错误'
      await cleanup({ preserveGeneration: true, preserveWasConnected: false })
      activeStreamGeneration = 0
    } finally {
      if (operationGeneration === generation) {
        isConnecting.value = false
      }
    }
  }

  async function startUdpWithSnapshot(snapshot: ValidatedUdpSnapshot): Promise<void> {
    videoSource.value = 'udp'
    store.setVideoSource('udp')
    await connect({ udpSnapshot: snapshot })
  }

  async function switchSource(nextSource: VideoSource, autoConnect = true): Promise<void> {
    videoSource.value = nextSource
    store.setVideoSource(nextSource)
    if (autoConnect) {
      await connect()
    } else {
      await stop()
    }
  }

  function handleVideoConnected(connected: boolean): void {
    if (!connected) {
      void stop()
      return
    }
    wasConnected.value = true
    cameraStatus.value =
      videoSource.value === 'camera'
        ? '摄像头 (直连)'
        : videoSource.value === 'file'
          ? '视频文件播放中'
          : `UDP (${udpConfig.value.port})`
  }

  async function initialize(): Promise<{ benchmarkMode: boolean }> {
    const initGeneration = operationGeneration
    if (typeof ResizeObserver !== 'undefined') {
      nativeResizeObserver = new ResizeObserver(scheduleNativeViewport)
      if (videoAreaEl.value) {
        nativeResizeObserver.observe(videoAreaEl.value)
      }
    }
    if (typeof globalThis.window?.addEventListener === 'function') {
      globalThis.window.addEventListener('resize', scheduleNativeViewport)
    }

    try {
      if (globalThis.window?.api?.udpStream?.getStatus) {
        const udpStatus = await globalThis.window.api.udpStream.getStatus()
        if (!disposed && operationGeneration === initGeneration && udpStatus?.running) {
          udpStreamStatus.value = 'connected'
          console.log('[CockpitVideo] UDP 流服务运行中')
        }
      }
    } catch (error) {
      console.warn('[CockpitVideo] 获取服务器状态失败:', error)
    }

    if (globalThis.window?.api?.udpStream?.onError) {
      udpErrorCleanup = globalThis.window.api.udpStream.onError((error: string) => {
        if (disposed || activeStreamGeneration === 0 || activeVideoSource.value !== 'udp') {
          return
        }
        console.error('[UDP] 错误:', error)
        udpLastError.value = error
        udpStreamStatus.value = 'error'
        videoStatus.value = `UDP 错误: ${error}`
      })
    }

    await loadCameraDevices()

    if (globalThis.window?.api?.udpStream?.getBenchmarkConfig) {
      const benchmark = await globalThis.window.api.udpStream.getBenchmarkConfig()
      benchmarkMode = Boolean(benchmark)
      if (benchmark && !disposed) {
        videoSource.value = 'udp'
        udpConfig.value = {
          ...udpConfig.value,
          host: '127.0.0.1',
          sourceHost: '127.0.0.1',
          port: benchmark.port,
          codec: 'h265',
          renderer: benchmark.renderer
        }
        await startUdpStream()
      }
    }

    return { benchmarkMode }
  }

  function activate(): void {
    if (wasConnected.value && !activeStreamGeneration && !isConnecting.value) {
      console.log('[CockpitVideo] 自动重连视频源...')
      void connect()
    }
  }

  function deactivate(): void {
    void cleanup({ preserveGeneration: false, preserveWasConnected: true })
  }

  function dispose(): void {
    disposed = true
    nativeResizeObserver?.disconnect()
    nativeResizeObserver = null
    if (typeof globalThis.window?.removeEventListener === 'function') {
      globalThis.window.removeEventListener('resize', scheduleNativeViewport)
    }
    toggleNativeDocumentClass(false)
    if (udpErrorCleanup) {
      udpErrorCleanup()
      udpErrorCleanup = null
    }
    void cleanup({ preserveGeneration: false, preserveWasConnected: false })
  }

  return {
    // Store state refs
    videoStatus,
    cameraStatus,
    videoSource,
    videoFilePath,
    selectedCameraId,
    isConnecting,
    wasConnected,
    videoSize,
    udpStreamStatus,
    udpStats,
    udpConfig,

    // Viewport element refs & binder
    videoAreaEl,
    videoEl,
    udpMjpegImageEl,
    udpCanvasEl,
    cameraDevices,
    bindElements,

    // Rendering mode flags
    udpDirectCanvasActive,
    udpBackendMjpegActive,
    udpNativeActive,
    udpMjpegStreamUrl,
    activeVideoSource,
    activeUdpSnapshot,
    udpLastError,
    udpRuntimePhase,
    udpRuntimeLabel,

    // Zoom state & controls
    videoZoom,
    videoZoomText,
    isZoomed,
    setVideoZoom,
    zoomIn,
    zoomOut,
    resetZoom,

    // Codec & stats display
    codecOptions,
    udpDecoderBackendLabel,
    udpOutputResolutionLabel,

    // Handlers & lifecycle
    handleMjpegStreamLoad,
    handleVideoConnected,
    loadCameraDevices,
    connect,
    stop,
    cleanup,
    switchSource,
    startUdpStream,
    startUdpWithSnapshot,
    stopUdpStream,
    startVideoFile,
    connectCamera,
    syncNativeViewport,
    scheduleNativeViewport,
    initialize,
    activate,
    deactivate,
    dispose
  }
}

export type CockpitVideoController = {
  [K in keyof ReturnType<typeof useCockpitVideo>]: ReturnType<typeof useCockpitVideo>[K] extends
    | Ref<infer V>
    | ComputedRef<infer V>
    ? Ref<V> | ComputedRef<V>
    : ReturnType<typeof useCockpitVideo>[K]
}
