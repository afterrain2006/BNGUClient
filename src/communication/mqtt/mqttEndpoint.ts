export const DEFAULT_MQTT_SCHEME = 'mqtt' as const
export const DEFAULT_MQTT_HOST = '127.0.0.1'
export const DEFAULT_MQTT_PORT = 3333
export const DEFAULT_MQTT_BROKER_URL = `${DEFAULT_MQTT_SCHEME}://${DEFAULT_MQTT_HOST}:${DEFAULT_MQTT_PORT}`

export interface MqttEndpointInput {
  host?: string
  port?: number | string
  brokerUrl?: string
}

export type MqttValidationResult<T> =
  | ({ ok: true } & T)
  | {
      ok: false
      error: string
    }

export type MqttEndpointResult = MqttValidationResult<{
  scheme: typeof DEFAULT_MQTT_SCHEME
  host: string
  port: number
  brokerUrl: string
}>

const SCHEME_REGEX = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//
const HOSTNAME_LABEL_REGEX = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/
const NUMERIC_DOTS_REGEX = /^[0-9.]+$/

export function isValidIpv4(value: string): boolean {
  const parts = value.split('.')
  if (parts.length !== 4) return false
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false
    if (part.length > 1 && part.startsWith('0')) return false
    const num = Number(part)
    if (!Number.isInteger(num) || num < 0 || num > 255) return false
  }
  return true
}

function isValidIpv6(value: string): boolean {
  if (!value || !value.includes(':') || /[^0-9a-fA-F:.]/.test(value)) {
    return false
  }
  const doubleColonParts = value.split('::')
  if (doubleColonParts.length > 2) return false

  const validateGroups = (part: string): number | null => {
    if (part === '') return 0
    const groups = part.split(':')
    let count = 0
    for (let i = 0; i < groups.length; i += 1) {
      const group = groups[i]
      if (group.includes('.')) {
        if (i !== groups.length - 1 || !isValidIpv4(group)) return null
        count += 2
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null
        count += 1
      }
    }
    return count
  }

  if (doubleColonParts.length === 2) {
    // An embedded IPv4 address must terminate the whole address.
    if (doubleColonParts[0].includes('.')) return false
    const leftCount = validateGroups(doubleColonParts[0])
    const rightCount = validateGroups(doubleColonParts[1])
    if (leftCount === null || rightCount === null) return false
    return leftCount + rightCount < 8
  }

  const totalCount = validateGroups(doubleColonParts[0])
  return totalCount === 8
}

function isValidHostname(value: string): boolean {
  if (value.length === 0 || value.length > 253) return false
  if (NUMERIC_DOTS_REGEX.test(value)) {
    return isValidIpv4(value)
  }
  const labels = value.split('.')
  if (labels.some(label => !HOSTNAME_LABEL_REGEX.test(label))) {
    return false
  }
  return true
}

export function formatMqttBrokerUrl(host: string, port: number): string {
  const normalizedHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  return `${DEFAULT_MQTT_SCHEME}://${normalizedHost}:${port}`
}

export function validateMqttHost(rawHost: unknown): MqttValidationResult<{ host: string }> {
  if (typeof rawHost !== 'string') {
    return { ok: false, error: 'MQTT 主机地址无效，请填写有效的 IP 或主机名' }
  }
  const trimmed = rawHost.trim()
  if (!trimmed) {
    return { ok: false, error: 'MQTT 主机地址不能为空' }
  }
  if (/\s/.test(trimmed)) {
    return { ok: false, error: 'MQTT 主机地址不能包含空格' }
  }
  if (trimmed.includes('://')) {
    return { ok: false, error: 'IP / 主机地址字段请不要包含协议前缀（如 mqtt://）' }
  }
  if (/[/?#@]/.test(trimmed)) {
    return { ok: false, error: 'MQTT 主机地址格式无效，不能包含路径、参数或认证信息' }
  }

  if (trimmed.startsWith('[') || trimmed.endsWith(']')) {
    if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
      return { ok: false, error: 'MQTT IPv6 地址括号不匹配' }
    }
    const inner = trimmed.slice(1, -1)
    if (!isValidIpv6(inner)) {
      return { ok: false, error: `MQTT IPv6 地址 "${trimmed}" 格式无效` }
    }
    return { ok: true, host: inner }
  }

  if (trimmed.includes(':')) {
    if (isValidIpv6(trimmed)) {
      return { ok: true, host: trimmed }
    }
    return { ok: false, error: 'MQTT 主机地址格式无效，请在端口栏单独填写端口' }
  }

  if (!isValidHostname(trimmed)) {
    return { ok: false, error: `MQTT 主机地址 "${trimmed}" 格式无效` }
  }

  return { ok: true, host: trimmed }
}

export function validateMqttPort(rawPort: unknown): MqttValidationResult<{ port: number }> {
  if (typeof rawPort === 'string') {
    const trimmed = rawPort.trim()
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, error: 'MQTT 端口无效，请输入 1-65535 之间的整数' }
    }
    const parsed = Number(trimmed)
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      return { ok: false, error: 'MQTT 端口超出范围，请输入 1-65535 之间的整数' }
    }
    return { ok: true, port: parsed }
  }

  if (typeof rawPort !== 'number' || !Number.isInteger(rawPort) || rawPort < 1 || rawPort > 65535) {
    return { ok: false, error: 'MQTT 端口无效，请输入 1-65535 之间的整数' }
  }

  return { ok: true, port: rawPort }
}

export function parseMqttBrokerUrl(
  rawBrokerUrl: unknown,
  fallbackPort?: number | string
): MqttEndpointResult {
  if (typeof rawBrokerUrl !== 'string') {
    return { ok: false, error: 'MQTT 服务器地址无效，请输入如 mqtt://127.0.0.1:3333' }
  }
  const trimmed = rawBrokerUrl.trim()
  if (!trimmed) {
    return { ok: false, error: 'MQTT 服务器地址不能为空，请输入如 mqtt://127.0.0.1:3333' }
  }
  if (/\s/.test(trimmed)) {
    return { ok: false, error: 'MQTT 服务器地址不能包含空格' }
  }

  const schemeMatch = trimmed.match(SCHEME_REGEX)
  if (!schemeMatch) {
    return {
      ok: false,
      error: 'MQTT 服务器地址缺少协议前缀，请使用 mqtt://主机:端口 格式（例如 mqtt://127.0.0.1:3333）'
    }
  }

  const scheme = schemeMatch[1].toLowerCase()
  if (scheme !== DEFAULT_MQTT_SCHEME) {
    return {
      ok: false,
      error: `不支持的 MQTT 协议 "${scheme}://"，当前后端仅支持 mqtt://（明文 TCP）`
    }
  }

  const rest = trimmed.slice(schemeMatch[0].length)
  if (!rest) {
    return { ok: false, error: 'MQTT 服务器地址缺少主机名或 IP' }
  }
  if (/[/?#]/.test(rest)) {
    return { ok: false, error: 'MQTT 服务器地址不支持路径、查询参数或片段，请使用 mqtt://主机:端口 格式' }
  }
  if (rest.includes('@')) {
    return { ok: false, error: 'MQTT 服务器地址不支持内嵌用户名或密码，请在对应输入框中填写' }
  }

  let rawHost = ''
  let rawPort: string | undefined

  if (rest.startsWith('[')) {
    const closeIdx = rest.indexOf(']')
    if (closeIdx < 0) {
      return { ok: false, error: 'MQTT 服务器地址中的 IPv6 括号不匹配' }
    }
    rawHost = rest.slice(0, closeIdx + 1)
    const afterHost = rest.slice(closeIdx + 1)
    if (afterHost.length > 0) {
      if (!afterHost.startsWith(':')) {
        return { ok: false, error: 'MQTT 服务器地址格式无效' }
      }
      rawPort = afterHost.slice(1)
    }
  } else {
    const firstColon = rest.indexOf(':')
    const lastColon = rest.lastIndexOf(':')
    if (firstColon !== lastColon) {
      return { ok: false, error: 'MQTT 服务器地址格式无效（IPv6 地址请使用方括号包裹，如 mqtt://[::1]:3333）' }
    }
    if (firstColon >= 0) {
      rawHost = rest.slice(0, firstColon)
      rawPort = rest.slice(firstColon + 1)
    } else {
      rawHost = rest
    }
  }

  const hostResult = validateMqttHost(rawHost)
  if (!hostResult.ok) {
    return hostResult
  }

  let resolvedPort: number
  if (rawPort !== undefined) {
    if (rawPort === '') {
      return { ok: false, error: 'MQTT 服务器地址中的端口不能为空' }
    }
    const urlPortResult = validateMqttPort(rawPort)
    if (!urlPortResult.ok) {
      return urlPortResult
    }
    resolvedPort = urlPortResult.port
  } else if (fallbackPort !== undefined) {
    const fallbackResult = validateMqttPort(fallbackPort)
    if (!fallbackResult.ok) {
      return fallbackResult
    }
    resolvedPort = fallbackResult.port
  } else {
    resolvedPort = DEFAULT_MQTT_PORT
  }

  return {
    ok: true,
    scheme: DEFAULT_MQTT_SCHEME,
    host: hostResult.host,
    port: resolvedPort,
    brokerUrl: formatMqttBrokerUrl(hostResult.host, resolvedPort)
  }
}

export function resolveMqttEndpoint(input: MqttEndpointInput = {}): MqttEndpointResult {
  if (input.port !== undefined) {
    const portCheck = validateMqttPort(input.port)
    if (!portCheck.ok) {
      return portCheck
    }
  }

  if (input.host !== undefined) {
    const hostResult = validateMqttHost(input.host)
    if (!hostResult.ok) {
      return hostResult
    }
    if (input.brokerUrl !== undefined) {
      const urlCheck = parseMqttBrokerUrl(input.brokerUrl, input.port)
      if (!urlCheck.ok) {
        return urlCheck
      }
    }
    const portResult =
      input.port !== undefined
        ? validateMqttPort(input.port)
        : { ok: true as const, port: DEFAULT_MQTT_PORT }
    if (!portResult.ok) {
      return portResult
    }
    return {
      ok: true,
      scheme: DEFAULT_MQTT_SCHEME,
      host: hostResult.host,
      port: portResult.port,
      brokerUrl: formatMqttBrokerUrl(hostResult.host, portResult.port)
    }
  }

  if (input.brokerUrl !== undefined) {
    return parseMqttBrokerUrl(input.brokerUrl, input.port)
  }

  const portResult =
    input.port !== undefined
      ? validateMqttPort(input.port)
      : { ok: true as const, port: DEFAULT_MQTT_PORT }
  if (!portResult.ok) {
    return portResult
  }

  return {
    ok: true,
    scheme: DEFAULT_MQTT_SCHEME,
    host: DEFAULT_MQTT_HOST,
    port: portResult.port,
    brokerUrl: formatMqttBrokerUrl(DEFAULT_MQTT_HOST, portResult.port)
  }
}
