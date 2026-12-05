import { validateMqttHost, validateMqttPort } from '@/communication/mqtt/mqttEndpoint'
import type { UdpCodecType, UdpConfig, UdpStats } from '@/config/types'

export const DEFAULT_UDP_HOST = '0.0.0.0'
export const DEFAULT_UDP_SOURCE_HOST = ''
export const DEFAULT_UDP_PORT = 3334
export const DEFAULT_UDP_BUFFER_SIZE = 4 * 1024 * 1024
export const MIN_UDP_BUFFER_SIZE = 65536
export const MAX_UDP_BUFFER_SIZE = 32 * 1024 * 1024

export type ValidatedUdpCodec = 'auto' | 'mjpeg' | 'h265'
export type UdpRendererPreference = 'auto' | 'native' | 'mjpeg'

export interface ValidatedUdpSnapshot {
  readonly host: string
  readonly sourceHost: string
  readonly port: number
  readonly bufferSize: number
  readonly codec: ValidatedUdpCodec
  readonly renderer: UdpRendererPreference
}

export type UdpValidationResult =
  | {
      ok: true
      snapshot: ValidatedUdpSnapshot
      fieldErrors: Record<string, string>
    }
  | {
      ok: false
      error: string
      fieldErrors: Record<string, string>
    }

export type UdpRuntimePhase =
  | 'idle'
  | 'starting'
  | 'listening'
  | 'waiting-first-frame'
  | 'streaming'
  | 'error'

export function resolveUdpSnapshot(
  input: Partial<Omit<UdpConfig, 'port' | 'bufferSize'>> & {
    port?: number | string
    bufferSize?: number | string
  } = {}
): UdpValidationResult {
  const fieldErrors: Record<string, string> = {}

  const rawHost = input.host === undefined || input.host === '' ? DEFAULT_UDP_HOST : input.host
  const hostResult = validateMqttHost(rawHost)
  if (!hostResult.ok) {
    fieldErrors.host = `UDP 监听地址无效：${hostResult.error}`
  }

  let normalizedSourceHost = DEFAULT_UDP_SOURCE_HOST
  if (input.sourceHost !== undefined && input.sourceHost !== null && String(input.sourceHost).trim() !== '') {
    const sourceResult = validateMqttHost(String(input.sourceHost))
    if (!sourceResult.ok) {
      fieldErrors.sourceHost = `UDP 来源过滤地址无效：${sourceResult.error}`
    } else {
      normalizedSourceHost = sourceResult.host
    }
  }

  const portResult = validateMqttPort(input.port !== undefined ? input.port : DEFAULT_UDP_PORT)
  if (!portResult.ok) {
    fieldErrors.port = portResult.error.replace(/^MQTT/, 'UDP')
  }

  const rawBuffer =
    input.bufferSize !== undefined ? Number(input.bufferSize) : DEFAULT_UDP_BUFFER_SIZE
  if (
    !Number.isInteger(rawBuffer) ||
    rawBuffer < MIN_UDP_BUFFER_SIZE ||
    rawBuffer > MAX_UDP_BUFFER_SIZE
  ) {
    fieldErrors.bufferSize = 'UDP 缓冲区大小须为 64 KB 到 32 MB 之间的整数'
  }

  const rawCodec = (input.codec ?? 'auto') as UdpCodecType
  let normalizedCodec: ValidatedUdpCodec = 'auto'
  if (rawCodec === 'auto' || rawCodec === 'mjpeg' || rawCodec === 'h265') {
    normalizedCodec = rawCodec
  } else if (rawCodec === 'h264') {
    fieldErrors.codec = '当前版本已移除 H.264 前端解码，请选择自动检测、H.265 或 MJPEG'
  } else {
    fieldErrors.codec = `不支持的 UDP 编码类型 "${String(rawCodec)}"`
  }

  const rawRenderer = (input.renderer ?? 'auto') as UdpRendererPreference
  let normalizedRenderer: UdpRendererPreference = 'auto'
  if (rawRenderer === 'auto' || rawRenderer === 'native' || rawRenderer === 'mjpeg') {
    normalizedRenderer = rawRenderer
  } else {
    fieldErrors.renderer = `不支持的 UDP 显示方式 "${String(rawRenderer)}"`
  }

  if (normalizedRenderer === 'native' && normalizedCodec === 'mjpeg') {
    fieldErrors.renderer = '原生硬解仅支持 H.265 / 自动检测；MJPEG 视频请选择兼容显示'
  }

  const firstError = Object.values(fieldErrors)[0]
  if (firstError) {
    return {
      ok: false,
      error: firstError,
      fieldErrors
    }
  }

  const snapshot: ValidatedUdpSnapshot = Object.freeze({
    host: hostResult.ok ? hostResult.host : DEFAULT_UDP_HOST,
    sourceHost: normalizedSourceHost,
    port: portResult.ok ? portResult.port : DEFAULT_UDP_PORT,
    bufferSize: rawBuffer,
    codec: normalizedCodec,
    renderer: normalizedRenderer
  })

  return {
    ok: true,
    snapshot,
    fieldErrors: {}
  }
}

export function deriveUdpRuntimePhase(params: {
  udpStreamStatus: 'disconnected' | 'connecting' | 'connected' | 'error'
  udpStats: Partial<UdpStats>
  videoSize: { width: number; height: number }
  videoStatus: string
}): UdpRuntimePhase {
  if (params.udpStreamStatus === 'error') {
    return 'error'
  }
  if (params.udpStreamStatus === 'connecting') {
    return 'starting'
  }
  if (params.udpStreamStatus !== 'connected') {
    return 'idle'
  }
  const outputWidth = params.udpStats.outputWidth ?? 0
  const outputHeight = params.udpStats.outputHeight ?? 0
  const receivedFrames = params.udpStats.receivedFrames ?? 0
  const totalBytes = params.udpStats.totalBytes ?? 0
  const hasRenderedVideo =
    (params.videoSize.width > 0 && params.videoSize.height > 0) ||
    (outputWidth > 0 && outputHeight > 0) ||
    (receivedFrames > 0 && params.videoStatus === '')

  if (hasRenderedVideo) {
    return 'streaming'
  }
  if (totalBytes > 0 || receivedFrames > 0 || params.udpStats.decoderWaitingKeyframe) {
    return 'waiting-first-frame'
  }
  return 'listening'
}

export function formatUdpRuntimePhaseLabel(phase: UdpRuntimePhase): string {
  switch (phase) {
    case 'starting':
      return '正在启动监听...'
    case 'listening':
      return '端口已监听（等待数据包）'
    case 'waiting-first-frame':
      return '已收到数据 · 等待首帧'
    case 'streaming':
      return '有画面（正常接收）'
    case 'error':
      return '运行错误'
    default:
      return '未启动'
  }
}
