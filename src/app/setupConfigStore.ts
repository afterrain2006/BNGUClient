import { computed, reactive, ref } from 'vue'
import type { Team } from '@core/models/match/MatchState'
import type { ConfigFieldValues, WizardStepKey } from '@core/rules/configSchema'
import { deriveOperatorIdentityFromSlots } from '@core/rules/identitySchema'
import {
  COMPETITION_RULE_STORAGE_KEY,
  DEFAULT_COMPETITION_RULE_ID,
  OPERATOR_POSITIONS_STORAGE_KEY,
  competitionRuleManager,
  isValidCompetitionRuleId,
  validateOperatorPositionForRule,
  type CompetitionRuleDescriptor,
  type CompetitionRuleId,
  type OperatorPositionRecord,
  type StorageLike
} from '@/app/competitionRules'
import {
  DEFAULT_MQTT_BROKER_URL,
  DEFAULT_MQTT_HOST,
  DEFAULT_MQTT_PORT,
  formatMqttBrokerUrl,
  parseMqttBrokerUrl,
  resolveMqttEndpoint,
  validateMqttHost,
  validateMqttPort
} from '@/communication/mqtt/mqttEndpoint'
import {
  DEFAULT_UDP_BUFFER_SIZE,
  DEFAULT_UDP_HOST,
  DEFAULT_UDP_PORT,
  DEFAULT_UDP_SOURCE_HOST,
  resolveUdpSnapshot,
  type UdpRendererPreference,
  type ValidatedUdpCodec,
  type ValidatedUdpSnapshot
} from '@/communication/udp/udpEndpoint'
import type { UdpCodecType, VideoSource } from '@/config/types'

export const SETUP_CONFIG_STORAGE_KEY = 'bnguclient.setupConfig.v1'
export const SETUP_CONFIG_RAW_BACKUP_KEY = 'bnguclient.setupConfig.v1.rawBackup'
export const SETUP_CONFIG_SCHEMA_VERSION = 1 as const

const LEGACY_HUD_PRESENTATION_KEY = 'bnguclient.hudPresentation'
const LEGACY_F11_STORAGE_KEY = 'bnguclient.f11Enabled'
const LEGACY_DEBUG_MODE_KEY = 'bnguclient.debugMode'
const LEGACY_VIDEO_ZOOM_KEY = 'bnguclient.dashboard.videoZoom'

export const WIZARD_STEPS: ReadonlyArray<{
  key: WizardStepKey
  index: number
  title: string
  shortTitle: string
}> = [
  { key: 'rule', index: 1, title: '比赛规则', shortTitle: '比赛规则' },
  { key: 'identity', index: 2, title: '操控位置与机器人身份', shortTitle: '身份与岗位' },
  { key: 'mqtt', index: 3, title: 'MQTT 数据通信', shortTitle: 'MQTT 通信' },
  { key: 'udp', index: 4, title: 'UDP 视频图传', shortTitle: 'UDP 图传' },
  { key: 'confirm', index: 5, title: '配置确认与连接状态', shortTitle: '确认与状态' }
] as const

export type RecoveryNoticeCode =
  | 'migrated'
  | 'storage-unavailable'
  | 'corrupted-json'
  | 'invalid-version'
  | 'invalid-rule'
  | 'missing-fields'
  | 'invalid-operator-position'
  | 'invalid-mqtt-endpoint'
  | 'invalid-udp-config'

export interface RecoveryNotice {
  code: RecoveryNoticeCode
  severity: 'info' | 'warning' | 'error'
  message: string
  ruleId?: string
}

export interface PersistedMqttCommonConfig {
  host: string
  port: number
  brokerUrl: string
  username: string
}

export interface PersistedUdpCommonConfig {
  videoSource: VideoSource
  host: string
  sourceHost: string
  port: number
  bufferSize: number
  codec: ValidatedUdpCodec
  renderer: UdpRendererPreference
  selectedCameraId: string
  videoFilePath: string
}

export interface PersistedDisplayCommonConfig {
  hudPresentation: 'compact' | 'custom'
  f11Enabled: boolean
  debugMode: boolean
  videoZoom: number
}

export interface PersistedCommonConfig {
  mqtt: PersistedMqttCommonConfig
  udp: PersistedUdpCommonConfig
  display: PersistedDisplayCommonConfig
}

export interface PersistedRuleConfig {
  team: Team
  roleKey: string
  confirmedPosition: OperatorPositionRecord | null
  viewRobotName: string
  ruleOptions: Record<string, string | number | boolean>
}

export interface PersistedSetupConfigV1 {
  version: typeof SETUP_CONFIG_SCHEMA_VERSION
  activeRuleId: CompetitionRuleId
  confirmed: boolean
  confirmedRuleId: CompetitionRuleId | null
  confirmedAt: string | null
  common: PersistedCommonConfig
  byRule: Record<string, PersistedRuleConfig>
}

export interface DraftMqttConfig {
  host: string
  port: number | string
  brokerUrl: string
  username: string
}

export interface DraftUdpConfig {
  videoSource: VideoSource
  host: string
  sourceHost: string
  port: number | string
  bufferSize: number
  codec: UdpCodecType
  renderer: UdpRendererPreference
  selectedCameraId: string
  videoFilePath: string
}

export interface SetupConfigDraft {
  activeRuleId: CompetitionRuleId
  common: {
    mqtt: DraftMqttConfig
    udp: DraftUdpConfig
    display: PersistedDisplayCommonConfig
  }
  byRule: Record<string, PersistedRuleConfig>
}

export type SetupLoadSource = 'fresh' | 'migrated' | 'persisted-v1' | 'recovered'

export interface WizardStepStatus {
  key: WizardStepKey
  valid: boolean
  dirty: boolean
  missingPreconditions: string[]
  summary: string
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage
    }
  } catch {
    // Ignore restricted storage environments
  }
  return null
}

function clampZoom(value: unknown): number {
  const num = Number(value)
  if (!Number.isFinite(num)) return 1
  return Math.round(Math.min(10, Math.max(1, num)) * 10) / 10
}

function createDefaultCommonConfig(): PersistedCommonConfig {
  return {
    mqtt: {
      host: DEFAULT_MQTT_HOST,
      port: DEFAULT_MQTT_PORT,
      brokerUrl: DEFAULT_MQTT_BROKER_URL,
      username: ''
    },
    udp: {
      videoSource: 'udp',
      host: DEFAULT_UDP_HOST,
      sourceHost: DEFAULT_UDP_SOURCE_HOST,
      port: DEFAULT_UDP_PORT,
      bufferSize: DEFAULT_UDP_BUFFER_SIZE,
      codec: 'auto',
      renderer: 'auto',
      selectedCameraId: '',
      videoFilePath: ''
    },
    display: {
      hudPresentation: 'compact',
      f11Enabled: true,
      debugMode: false,
      videoZoom: 1
    }
  }
}

function createDefaultRuleConfig(rule: CompetitionRuleDescriptor): PersistedRuleConfig {
  const defaults = rule.configSchema.getDefaultValues()
  const ruleOptions: Record<string, string | number | boolean> = {}
  for (const field of rule.configSchema.fields) {
    if (field.section === 'custom-settings') {
      const val = defaults[field.key]
      if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
        ruleOptions[field.key] = val
      }
    }
  }
  return {
    team: defaults.team === 'blue' ? 'blue' : 'red',
    roleKey: typeof defaults.roleKey === 'string' ? defaults.roleKey : '',
    confirmedPosition: null,
    viewRobotName:
      typeof defaults.viewRobotName === 'string' && defaults.viewRobotName
        ? defaults.viewRobotName
        : (rule.viewableRobots[0]?.name ?? ''),
    ruleOptions
  }
}

function sanitizeRuleOptionsForRule(
  rule: CompetitionRuleDescriptor,
  raw: unknown
): Record<string, string | number | boolean> {
  const defaults = createDefaultRuleConfig(rule).ruleOptions
  const source = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {}
  const sanitized: Record<string, string | number | boolean> = { ...defaults }
  for (const field of rule.configSchema.fields) {
    if (field.section !== 'custom-settings') continue
    const candidate = source[field.key]
    if (typeof candidate === 'string' || typeof candidate === 'number' || typeof candidate === 'boolean') {
      if (typeof candidate === 'number' && !Number.isFinite(candidate)) continue
      sanitized[field.key] = candidate
    }
  }
  return sanitized
}

function clonePersistedConfig(config: PersistedSetupConfigV1): PersistedSetupConfigV1 {
  const byRule: Record<string, PersistedRuleConfig> = {}
  for (const [ruleId, ruleCfg] of Object.entries(config.byRule)) {
    byRule[ruleId] = {
      team: ruleCfg.team,
      roleKey: ruleCfg.roleKey,
      confirmedPosition: ruleCfg.confirmedPosition ? { ...ruleCfg.confirmedPosition } : null,
      viewRobotName: ruleCfg.viewRobotName,
      ruleOptions: { ...ruleCfg.ruleOptions }
    }
  }
  return {
    version: SETUP_CONFIG_SCHEMA_VERSION,
    activeRuleId: config.activeRuleId,
    confirmed: config.confirmed,
    confirmedRuleId: config.confirmedRuleId,
    confirmedAt: config.confirmedAt,
    common: {
      mqtt: { ...config.common.mqtt },
      udp: { ...config.common.udp },
      display: { ...config.common.display }
    },
    byRule
  }
}

function toDraftFromPersisted(config: PersistedSetupConfigV1): SetupConfigDraft {
  const cloned = clonePersistedConfig(config)
  return {
    activeRuleId: cloned.activeRuleId,
    common: {
      mqtt: { ...cloned.common.mqtt },
      udp: { ...cloned.common.udp },
      display: { ...cloned.common.display }
    },
    byRule: cloned.byRule
  }
}

function sanitizeForPersistence(
  config: PersistedSetupConfigV1,
  ruleRegistry: Record<string, CompetitionRuleDescriptor>
): PersistedSetupConfigV1 {
  const byRule: Record<string, PersistedRuleConfig> = {}
  for (const [ruleId, rule] of Object.entries(ruleRegistry)) {
    const existing = config.byRule[ruleId] ?? createDefaultRuleConfig(rule)
    const validatedPos = existing.confirmedPosition
      ? validateOperatorPositionForRule(ruleId, existing.confirmedPosition, ruleRegistry)
      : null
    byRule[ruleId] = {
      team: existing.team === 'blue' ? 'blue' : 'red',
      roleKey: typeof existing.roleKey === 'string' ? existing.roleKey : '',
      confirmedPosition: validatedPos ? { ...validatedPos } : null,
      viewRobotName:
        typeof existing.viewRobotName === 'string' && existing.viewRobotName
          ? existing.viewRobotName
          : (rule.viewableRobots[0]?.name ?? ''),
      ruleOptions: sanitizeRuleOptionsForRule(rule, existing.ruleOptions)
    }
  }
  return {
    version: SETUP_CONFIG_SCHEMA_VERSION,
    activeRuleId: isValidCompetitionRuleId(config.activeRuleId, ruleRegistry)
      ? config.activeRuleId
      : DEFAULT_COMPETITION_RULE_ID,
    confirmed: Boolean(config.confirmed),
    confirmedRuleId: config.confirmedRuleId,
    confirmedAt: config.confirmedAt,
    common: {
      mqtt: {
        host: String(config.common.mqtt.host),
        port: Number(config.common.mqtt.port),
        brokerUrl: String(config.common.mqtt.brokerUrl),
        username: String(config.common.mqtt.username ?? '')
        // password is intentionally excluded and NEVER persisted
      },
      udp: {
        videoSource:
          config.common.udp.videoSource === 'camera' || config.common.udp.videoSource === 'file'
            ? config.common.udp.videoSource
            : 'udp',
        host: String(config.common.udp.host),
        sourceHost: String(config.common.udp.sourceHost ?? ''),
        port: Number(config.common.udp.port),
        bufferSize: Number(config.common.udp.bufferSize),
        codec:
          config.common.udp.codec === 'mjpeg' || config.common.udp.codec === 'h265'
            ? config.common.udp.codec
            : 'auto',
        renderer:
          config.common.udp.renderer === 'native' || config.common.udp.renderer === 'mjpeg'
            ? config.common.udp.renderer
            : 'auto',
        selectedCameraId: String(config.common.udp.selectedCameraId ?? ''),
        videoFilePath: String(config.common.udp.videoFilePath ?? '')
      },
      display: {
        hudPresentation: config.common.display.hudPresentation === 'custom' ? 'custom' : 'compact',
        f11Enabled: Boolean(config.common.display.f11Enabled),
        debugMode: Boolean(config.common.display.debugMode),
        videoZoom: clampZoom(config.common.display.videoZoom)
      }
    },
    byRule
  }
}

export interface CreateSetupConfigStoreOptions {
  storage?: StorageLike | null
  ruleManager?: typeof competitionRuleManager
}

export function createSetupConfigStore(options: CreateSetupConfigStoreOptions = {}) {
  const ruleManager = options.ruleManager ?? competitionRuleManager
  const getStorage = (): StorageLike | null =>
    options.storage !== undefined ? options.storage : getDefaultStorage()

  const configEpoch = ref(1)
  const loadSource = ref<SetupLoadSource>('fresh')
  const recoveryNotices = ref<RecoveryNotice[]>([])
  // Runtime-only secret: never written to localStorage
  const runtimeMqttPassword = ref('')
  let preservedCorruptedRaw: string | null = null
  let storageReadFailed = false

  const createEmptyPersisted = (): PersistedSetupConfigV1 => {
    const byRule: Record<string, PersistedRuleConfig> = {}
    for (const rule of ruleManager.registeredRules.value) {
      byRule[rule.id] = createDefaultRuleConfig(rule)
    }
    return {
      version: SETUP_CONFIG_SCHEMA_VERSION,
      activeRuleId: DEFAULT_COMPETITION_RULE_ID,
      confirmed: false,
      confirmedRuleId: null,
      confirmedAt: null,
      common: createDefaultCommonConfig(),
      byRule
    }
  }

  const savedConfig = reactive<PersistedSetupConfigV1>(createEmptyPersisted())
  const draft = reactive<SetupConfigDraft>(toDraftFromPersisted(savedConfig))

  function ensureRuleDraftBucket(ruleId: CompetitionRuleId): PersistedRuleConfig {
    const rule = ruleManager.getRule(ruleId) ?? ruleManager.activeRule.value
    if (!draft.byRule[ruleId]) {
      draft.byRule[ruleId] = createDefaultRuleConfig(rule)
    }
    if (!savedConfig.byRule[ruleId]) {
      savedConfig.byRule[ruleId] = createDefaultRuleConfig(rule)
    }
    return draft.byRule[ruleId]
  }

  function applyRuleManagerFromConfig(target: PersistedSetupConfigV1): void {
    for (const rule of ruleManager.registeredRules.value) {
      const ruleCfg = target.byRule[rule.id]
      if (!ruleCfg) continue
      ruleManager.setDraftTeam(ruleCfg.team, rule.id)
      const validPos = ruleCfg.confirmedPosition
        ? validateOperatorPositionForRule(rule.id, ruleCfg.confirmedPosition, ruleManager.registry)
        : null
      if (validPos) {
        ruleManager.selectOperatorPosition(validPos.team, validPos.roleKey, rule.id)
      } else {
        ruleManager.clearOperatorPosition(rule.id)
      }
    }
    if (isValidCompetitionRuleId(target.activeRuleId, ruleManager.registry)) {
      ruleManager.selectCompetitionRule(target.activeRuleId)
    }
  }

  function migrateLegacyStorage(
    storage: StorageLike,
    notices: RecoveryNotice[]
  ): { migrated: boolean; config: PersistedSetupConfigV1 } {
    const base = createEmptyPersisted()
    let hasAnyLegacy = false

    const rawRule = storage.getItem(COMPETITION_RULE_STORAGE_KEY)
    if (rawRule !== null) {
      hasAnyLegacy = true
      let parsedRule: unknown = rawRule
      if (rawRule.startsWith('{') || rawRule.startsWith('"')) {
        try {
          parsedRule = JSON.parse(rawRule)
        } catch {
          parsedRule = rawRule
        }
      }
      if (parsedRule && typeof parsedRule === 'object' && 'ruleId' in parsedRule) {
        parsedRule = (parsedRule as { ruleId: unknown }).ruleId
      }
      if (isValidCompetitionRuleId(parsedRule, ruleManager.registry)) {
        base.activeRuleId = parsedRule
      } else {
        notices.push({
          code: 'invalid-rule',
          severity: 'warning',
          message: `旧配置中的赛季规则 "${String(parsedRule)}" 无效，已回退为默认规则 ${DEFAULT_COMPETITION_RULE_ID}。`
        })
      }
    }

    const rawPositions = storage.getItem(OPERATOR_POSITIONS_STORAGE_KEY)
    if (rawPositions !== null) {
      hasAnyLegacy = true
      try {
        const parsed = JSON.parse(rawPositions) as Record<string, unknown>
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const rule of ruleManager.registeredRules.value) {
            const candidate = parsed[rule.id]
            if (candidate !== undefined && candidate !== null) {
              const valid = validateOperatorPositionForRule(rule.id, candidate, ruleManager.registry)
              if (valid) {
                base.byRule[rule.id] = {
                  ...base.byRule[rule.id],
                  team: valid.team,
                  roleKey: valid.roleKey,
                  confirmedPosition: valid
                }
              } else {
                notices.push({
                  code: 'invalid-operator-position',
                  severity: 'warning',
                  ruleId: rule.id,
                  message: `${rule.label} 中迁移的旧操控位置已失效或暂不可用于连接，已清空并需重新选择。`
                })
              }
            }
          }
        }
      } catch {
        notices.push({
          code: 'corrupted-json',
          severity: 'warning',
          message: '旧版操控位置记录无法解析，已保留原始记录并重置为未选择状态。'
        })
      }
    }

    const rawHud = storage.getItem(LEGACY_HUD_PRESENTATION_KEY)
    if (rawHud === 'custom' || rawHud === 'compact') {
      hasAnyLegacy = true
      base.common.display.hudPresentation = rawHud
    }

    const rawF11 = storage.getItem(LEGACY_F11_STORAGE_KEY)
    if (rawF11 === '0' || rawF11 === '1') {
      hasAnyLegacy = true
      base.common.display.f11Enabled = rawF11 !== '0'
    }

    const rawDebug = storage.getItem(LEGACY_DEBUG_MODE_KEY)
    if (rawDebug === '0' || rawDebug === '1') {
      hasAnyLegacy = true
      base.common.display.debugMode = rawDebug === '1'
    }

    const rawZoom = storage.getItem(LEGACY_VIDEO_ZOOM_KEY)
    if (rawZoom !== null) {
      hasAnyLegacy = true
      base.common.display.videoZoom = clampZoom(rawZoom)
    }

    if (hasAnyLegacy) {
      base.confirmed = false
      base.confirmedRuleId = null
      base.confirmedAt = null
      notices.unshift({
        code: 'migrated',
        severity: 'info',
        message: '已从旧版配置迁移赛季、操控位置与显示偏好（原始记录已保留）。请核对参数后手动确认连接。'
      })
    }

    return { migrated: hasAnyLegacy, config: base }
  }

  function parsePersistedV1(
    raw: string,
    notices: RecoveryNotice[]
  ): {
    source: SetupLoadSource
    persisted: PersistedSetupConfigV1
    draftOverrides?: { mqtt?: Partial<DraftMqttConfig>; udp?: Partial<DraftUdpConfig> }
  } {
    const base = createEmptyPersisted()
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      preservedCorruptedRaw = raw
      notices.push({
        code: 'corrupted-json',
        severity: 'error',
        message: '本地向导配置（bnguclient.setupConfig.v1）格式损坏，已保留原始记录并恢复为默认配置，请核对后重新保存确认。'
      })
      return { source: 'recovered', persisted: base }
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      preservedCorruptedRaw = raw
      notices.push({
        code: 'corrupted-json',
        severity: 'error',
        message: '本地向导配置结构异常，已保留原始记录并恢复为默认配置。'
      })
      return { source: 'recovered', persisted: base }
    }

    const obj = parsed as Record<string, unknown>
    if (obj.version !== SETUP_CONFIG_SCHEMA_VERSION) {
      preservedCorruptedRaw = raw
      notices.push({
        code: 'invalid-version',
        severity: 'warning',
        message: `不支持的配置版本 "${String(obj.version)}"，已保留原始记录并回退为默认配置，请重新确认。`
      })
      return { source: 'recovered', persisted: base }
    }

    let hadRecovery = false
    let draftOverrides: { mqtt?: Partial<DraftMqttConfig>; udp?: Partial<DraftUdpConfig> } | undefined

    if (isValidCompetitionRuleId(obj.activeRuleId, ruleManager.registry)) {
      base.activeRuleId = obj.activeRuleId
    } else {
      hadRecovery = true
      notices.push({
        code: 'invalid-rule',
        severity: 'warning',
        message: `配置中的比赛规则 "${String(obj.activeRuleId ?? '')}" 不可用，已回退为默认规则 ${DEFAULT_COMPETITION_RULE_ID}。`
      })
    }

    // Parse common section
    const rawCommon =
      obj.common && typeof obj.common === 'object' && !Array.isArray(obj.common)
        ? (obj.common as Record<string, unknown>)
        : null
    if (!rawCommon) {
      hadRecovery = true
      notices.push({
        code: 'missing-fields',
        severity: 'warning',
        message: '配置缺少公共网络与图传段，已用安全默认值补齐。'
      })
    } else {
      const rawMqtt =
        rawCommon.mqtt && typeof rawCommon.mqtt === 'object' && !Array.isArray(rawCommon.mqtt)
          ? (rawCommon.mqtt as Record<string, unknown>)
          : null
      if (!rawMqtt) {
        hadRecovery = true
        notices.push({
          code: 'missing-fields',
          severity: 'warning',
          message: '配置缺少 MQTT 段落，已补齐默认端点。'
        })
      } else {
        const mqttRes = resolveMqttEndpoint({
          host: typeof rawMqtt.host === 'string' ? rawMqtt.host : undefined,
          brokerUrl: typeof rawMqtt.brokerUrl === 'string' ? rawMqtt.brokerUrl : undefined,
          port:
            typeof rawMqtt.port === 'number' || typeof rawMqtt.port === 'string'
              ? rawMqtt.port
              : undefined
        })
        const url = parseMqttBrokerUrl(rawMqtt.brokerUrl, mqttRes.ok ? mqttRes.port : undefined)
        if (mqttRes.ok && url.ok && typeof rawMqtt.host === 'string' && rawMqtt.port !== undefined &&
            mqttRes.host === url.host && mqttRes.port === url.port) {
          base.common.mqtt = {
            host: mqttRes.host,
            port: mqttRes.port,
            brokerUrl: mqttRes.brokerUrl,
            username: typeof rawMqtt.username === 'string' ? rawMqtt.username : ''
          }
        } else {
          hadRecovery = true
          notices.push({
            code: 'invalid-mqtt-endpoint',
            severity: 'error',
            message: `已保存的 MQTT 端点无效（${mqttRes.ok ? '主机、端口和服务器地址缺失或不一致' : mqttRes.error}），请修正后重新确认。`
          })
          draftOverrides = {
            ...(draftOverrides ?? {}),
            mqtt: {
              host: typeof rawMqtt.host === 'string' ? rawMqtt.host : '',
              port:
                typeof rawMqtt.port === 'number' || typeof rawMqtt.port === 'string'
                  ? rawMqtt.port
                  : '',
              brokerUrl: typeof rawMqtt.brokerUrl === 'string' ? rawMqtt.brokerUrl : '',
              username: typeof rawMqtt.username === 'string' ? rawMqtt.username : ''
            }
          }
        }
      }

      const rawUdp =
        rawCommon.udp && typeof rawCommon.udp === 'object' && !Array.isArray(rawCommon.udp)
          ? (rawCommon.udp as Record<string, unknown>)
          : null
      if (!rawUdp) {
        hadRecovery = true
        notices.push({
          code: 'missing-fields',
          severity: 'warning',
          message: '配置缺少 UDP 图传段落，已补齐默认监听端口 3334。'
        })
      } else {
        const udpRes = resolveUdpSnapshot({
          host: typeof rawUdp.host === 'string' ? rawUdp.host : undefined,
          sourceHost: typeof rawUdp.sourceHost === 'string' ? rawUdp.sourceHost : '',
          port:
            typeof rawUdp.port === 'number' || typeof rawUdp.port === 'string'
              ? rawUdp.port
              : undefined,
          bufferSize:
            typeof rawUdp.bufferSize === 'number' || typeof rawUdp.bufferSize === 'string'
              ? rawUdp.bufferSize
              : undefined,
          codec: typeof rawUdp.codec === 'string' ? (rawUdp.codec as UdpCodecType) : undefined,
          renderer:
            typeof rawUdp.renderer === 'string'
              ? (rawUdp.renderer as UdpRendererPreference)
              : undefined
        })
        if (udpRes.ok) {
          base.common.udp = {
            videoSource:
              rawUdp.videoSource === 'camera' || rawUdp.videoSource === 'file'
                ? rawUdp.videoSource
                : 'udp',
            host: udpRes.snapshot.host,
            sourceHost: udpRes.snapshot.sourceHost,
            port: udpRes.snapshot.port,
            bufferSize: udpRes.snapshot.bufferSize,
            codec: udpRes.snapshot.codec,
            renderer: udpRes.snapshot.renderer,
            selectedCameraId:
              typeof rawUdp.selectedCameraId === 'string' ? rawUdp.selectedCameraId : '',
            videoFilePath: typeof rawUdp.videoFilePath === 'string' ? rawUdp.videoFilePath : ''
          }
        } else {
          hadRecovery = true
          notices.push({
            code: 'invalid-udp-config',
            severity: 'warning',
            message: `已保存的 UDP 参数无效（${udpRes.error}），已回退为默认值，请检查图传配置。`
          })
        }
      }

      const rawDisplay =
        rawCommon.display &&
        typeof rawCommon.display === 'object' &&
        !Array.isArray(rawCommon.display)
          ? (rawCommon.display as Record<string, unknown>)
          : null
      if (rawDisplay) {
        base.common.display = {
          hudPresentation: rawDisplay.hudPresentation === 'custom' ? 'custom' : 'compact',
          f11Enabled: rawDisplay.f11Enabled !== false,
          debugMode: Boolean(rawDisplay.debugMode),
          videoZoom: clampZoom(rawDisplay.videoZoom)
        }
      }
    }

    // Parse per-rule section
    const rawByRule =
      obj.byRule && typeof obj.byRule === 'object' && !Array.isArray(obj.byRule)
        ? (obj.byRule as Record<string, unknown>)
        : {}

    for (const rule of ruleManager.registeredRules.value) {
      const candidate = rawByRule[rule.id]
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
        continue
      }
      const ruleObj = candidate as Record<string, unknown>
      const team: Team = ruleObj.team === 'blue' ? 'blue' : 'red'
      const rawRoleKey = typeof ruleObj.roleKey === 'string' ? ruleObj.roleKey : ''
      const viewRobotName =
        typeof ruleObj.viewRobotName === 'string' &&
        rule.viewableRobots.some(r => r.name === ruleObj.viewRobotName)
          ? ruleObj.viewRobotName
          : (rule.viewableRobots[0]?.name ?? '')
      const ruleOptions = sanitizeRuleOptionsForRule(rule, ruleObj.ruleOptions)

      let confirmedPosition: OperatorPositionRecord | null = null
      let validRoleKey = ''

      if (ruleObj.confirmedPosition !== undefined && ruleObj.confirmedPosition !== null) {
        const checked = validateOperatorPositionForRule(
          rule.id,
          ruleObj.confirmedPosition,
          ruleManager.registry
        )
        if (checked && checked.team === ruleObj.team && checked.roleKey === rawRoleKey) {
          confirmedPosition = checked
          validRoleKey = checked.roleKey
        } else {
          hadRecovery = true
          notices.push({
            code: 'invalid-operator-position',
            severity: 'warning',
            ruleId: rule.id,
            message: `${rule.label} 已保存的操控位置已失效或不兼容当前规则，已清空该岗位，请在步骤 2 重新选择。`
          })
        }
      } else if (rawRoleKey) {
        if (obj.confirmed === true && rule.id === base.activeRuleId) {
          hadRecovery = true
          notices.push({
            code: 'invalid-operator-position',
            severity: 'warning',
            ruleId: rule.id,
            message: '缺少已确认的操控位置，请在步骤 2 核对阵营和岗位后重新确认。'
          })
        }
        const derived = deriveOperatorIdentityFromSlots(
          team,
          rawRoleKey,
          rule.operatorRoleSlots,
          rule.parseClientId
        )
        if (derived) {
          validRoleKey = derived.roleKey
          confirmedPosition = {
            ruleId: rule.id,
            ...derived
          }
        } else {
          hadRecovery = true
          notices.push({
            code: 'invalid-operator-position',
            severity: 'warning',
            ruleId: rule.id,
            message: `${rule.label} 保存的岗位 "${rawRoleKey}" 已失效或待验证不可连接，已清空并需重新选择。`
          })
        }
      }

      base.byRule[rule.id] = {
        team,
        roleKey: validRoleKey,
        confirmedPosition,
        viewRobotName,
        ruleOptions
      }
    }

    if (typeof obj.confirmed !== 'boolean') {
      hadRecovery = true
      notices.push({ code: 'missing-fields', severity: 'warning', message: '确认状态无效，请核对配置后重新确认。' })
    }
    const activeRulePosValid = Boolean(base.byRule[base.activeRuleId]?.confirmedPosition)
    const activeRuleConfirmed =
      !hadRecovery &&
      obj.confirmed === true &&
      obj.confirmedRuleId === base.activeRuleId &&
      activeRulePosValid &&
      !draftOverrides?.mqtt

    base.confirmed = activeRuleConfirmed
    base.confirmedRuleId = activeRuleConfirmed ? base.activeRuleId : null
    base.confirmedAt =
      activeRuleConfirmed && typeof obj.confirmedAt === 'string' ? obj.confirmedAt : null

    return {
      source: hadRecovery ? 'recovered' : 'persisted-v1',
      persisted: base,
      draftOverrides
    }
  }

  function assignPersistedToReactive(
    persisted: PersistedSetupConfigV1,
    draftOverrides?: { mqtt?: Partial<DraftMqttConfig>; udp?: Partial<DraftUdpConfig> }
  ): void {
    const cloned = clonePersistedConfig(persisted)
    savedConfig.version = cloned.version
    savedConfig.activeRuleId = cloned.activeRuleId
    savedConfig.confirmed = cloned.confirmed
    savedConfig.confirmedRuleId = cloned.confirmedRuleId
    savedConfig.confirmedAt = cloned.confirmedAt
    savedConfig.common = cloned.common
    savedConfig.byRule = cloned.byRule

    const nextDraft = toDraftFromPersisted(cloned)
    if (draftOverrides?.mqtt) {
      nextDraft.common.mqtt = {
        ...nextDraft.common.mqtt,
        ...draftOverrides.mqtt
      }
    }
    if (draftOverrides?.udp) {
      nextDraft.common.udp = {
        ...nextDraft.common.udp,
        ...draftOverrides.udp
      }
    }
    draft.activeRuleId = nextDraft.activeRuleId
    draft.common = nextDraft.common
    draft.byRule = nextDraft.byRule
  }

  function writePersistedToStorage(payload: PersistedSetupConfigV1): string | null {
    const storage = getStorage()
    if (!storage || storageReadFailed) return '本地存储不可用，请检查程序目录的写入权限并重新启动。'
    try {
      if (preservedCorruptedRaw !== null) {
        storage.setItem(SETUP_CONFIG_RAW_BACKUP_KEY, preservedCorruptedRaw)
        preservedCorruptedRaw = null
      }
      const clean = sanitizeForPersistence(payload, ruleManager.registry)
      storage.setItem(SETUP_CONFIG_STORAGE_KEY, JSON.stringify(clean))
      return null
    } catch {
      return '本地配置写入失败，草稿已保留。请检查磁盘空间和程序目录的写入权限。'
    }
  }

  function load(): void {
    configEpoch.value += 1
    preservedCorruptedRaw = null
    const notices: RecoveryNotice[] = []
    const storage = getStorage()

    storageReadFailed = false
    let rawV1: string | null
    let migrated: ReturnType<typeof migrateLegacyStorage> | undefined
    try {
      if (!storage) throw new Error('Storage unavailable')
      rawV1 = storage.getItem(SETUP_CONFIG_STORAGE_KEY)
      if (rawV1 === null) migrated = migrateLegacyStorage(storage, notices)
    } catch {
      storageReadFailed = true
      const fresh = createEmptyPersisted()
      assignPersistedToReactive(fresh)
      loadSource.value = 'recovered'
      recoveryNotices.value = [{
        code: 'storage-unavailable',
        severity: 'error',
        message: '无法读取本地配置，已暂停自动连接和保存。可在步骤 3、4 手动连接，请检查程序目录权限。'
      }]
      applyRuleManagerFromConfig(fresh)
      return
    }

    if (rawV1 !== null) {
      const parsed = parsePersistedV1(rawV1, notices)
      assignPersistedToReactive(parsed.persisted, parsed.draftOverrides)
      loadSource.value = parsed.source
      recoveryNotices.value = notices
      applyRuleManagerFromConfig(parsed.persisted)
      return
    }

    if (!migrated) return
    assignPersistedToReactive(migrated.config)
    loadSource.value = migrated.migrated ? 'migrated' : 'fresh'
    recoveryNotices.value = notices
    applyRuleManagerFromConfig(migrated.config)
    if (migrated.migrated) {
      // Save v1 migrated record while keeping ALL original legacy keys untouched!
      const error = writePersistedToStorage(migrated.config)
      if (error) notices.push({ code: 'storage-unavailable', severity: 'warning', message: error })
    }
  }

  // ==================== Computed Evaluations & Dependency Gates ====================

  const activeRule = computed<CompetitionRuleDescriptor>(
    () => ruleManager.getRule(draft.activeRuleId) ?? ruleManager.activeRule.value
  )

  const activeRuleDraft = computed<PersistedRuleConfig>(() =>
    ensureRuleDraftBucket(draft.activeRuleId)
  )

  const activeRuleSaved = computed<PersistedRuleConfig>(() => {
    const id = draft.activeRuleId
    return savedConfig.byRule[id] ?? createDefaultRuleConfig(activeRule.value)
  })

  const activeRuleSchemaValues = computed<ConfigFieldValues>(() => ({
    team: activeRuleDraft.value.team,
    roleKey: activeRuleDraft.value.roleKey,
    viewRobotName: activeRuleDraft.value.viewRobotName,
    ...activeRuleDraft.value.ruleOptions
  }))

  const activeRuleEvaluation = computed(() =>
    activeRule.value.configSchema.evaluate(activeRuleSchemaValues.value)
  )

  const derivedOperatorIdentity = computed<OperatorPositionRecord | null>(() => {
    const rule = activeRule.value
    const derived = deriveOperatorIdentityFromSlots(
      activeRuleDraft.value.team,
      activeRuleDraft.value.roleKey,
      rule.operatorRoleSlots,
      rule.parseClientId
    )
    if (!derived) return null
    return {
      ruleId: rule.id,
      ...derived
    }
  })

  const mqttHostValidation = computed(() => validateMqttHost(draft.common.mqtt.host))
  const mqttPortValidation = computed(() => validateMqttPort(draft.common.mqtt.port))

  const mqttEndpointValidation = computed(() => {
    if (!mqttHostValidation.value.ok) return mqttHostValidation.value
    if (!mqttPortValidation.value.ok) return mqttPortValidation.value
    const urlRes = parseMqttBrokerUrl(draft.common.mqtt.brokerUrl, draft.common.mqtt.port)
    if (!urlRes.ok) return urlRes
    if (urlRes.host !== mqttHostValidation.value.host || urlRes.port !== mqttPortValidation.value.port) {
      return { ok: false as const, error: '主机、端口与服务器地址不一致，请重新填写服务器地址。' }
    }
    return urlRes
  })

  const udpValidation = computed(() =>
    resolveUdpSnapshot({
      host: draft.common.udp.host,
      sourceHost: draft.common.udp.sourceHost,
      port: draft.common.udp.port,
      bufferSize: draft.common.udp.bufferSize,
      codec: draft.common.udp.codec,
      renderer: draft.common.udp.renderer
    })
  )

  const isRuleDirty = computed(() => draft.activeRuleId !== savedConfig.activeRuleId)

  const isIdentityDirty = computed(() => {
    const d = activeRuleDraft.value
    const s = activeRuleSaved.value
    return (
      d.team !== s.team ||
      d.roleKey !== s.roleKey ||
      d.viewRobotName !== s.viewRobotName
    )
  })

  const isMqttDirty = computed(() => {
    const d = draft.common.mqtt
    const s = savedConfig.common.mqtt
    return (
      d.host !== s.host ||
      String(d.port) !== String(s.port) ||
      d.brokerUrl !== s.brokerUrl ||
      d.username !== s.username
    )
  })

  const isUdpDirty = computed(() => {
    const d = draft.common.udp
    const s = savedConfig.common.udp
    return (
      d.videoSource !== s.videoSource ||
      d.host !== s.host ||
      d.sourceHost !== s.sourceHost ||
      String(d.port) !== String(s.port) ||
      d.bufferSize !== s.bufferSize ||
      d.codec !== s.codec ||
      d.renderer !== s.renderer ||
      d.selectedCameraId !== s.selectedCameraId ||
      d.videoFilePath !== s.videoFilePath
    )
  })

  const isDisplayOrRuleOptionsDirty = computed(() => {
    const dDisp = draft.common.display
    const sDisp = savedConfig.common.display
    if (
      dDisp.hudPresentation !== sDisp.hudPresentation ||
      dDisp.f11Enabled !== sDisp.f11Enabled ||
      dDisp.debugMode !== sDisp.debugMode ||
      dDisp.videoZoom !== sDisp.videoZoom
    ) {
      return true
    }
    return JSON.stringify(activeRuleDraft.value.ruleOptions) !== JSON.stringify(activeRuleSaved.value.ruleOptions)
  })

  const hasUnsavedChanges = computed(
    () =>
      isRuleDirty.value ||
      isIdentityDirty.value ||
      isMqttDirty.value ||
      isUdpDirty.value ||
      isDisplayOrRuleOptionsDirty.value
  )

  const isConfirmedForCurrentDraft = computed(
    () =>
      savedConfig.confirmed &&
      savedConfig.confirmedRuleId === draft.activeRuleId &&
      !hasUnsavedChanges.value &&
      derivedOperatorIdentity.value !== null &&
      mqttEndpointValidation.value.ok &&
      udpValidation.value.ok
  )

  const mqttConnectMissingPreconditions = computed<string[]>(() => {
    const missing: string[] = []
    if (!derivedOperatorIdentity.value) {
      missing.push(
        activeRuleEvaluation.value.errors.roleKey ??
          `缺少 ${activeRule.value.label} 的有效操控身份（请先在步骤 2 选择阵营与可用岗位）`
      )
    }
    if (!mqttEndpointValidation.value.ok) {
      missing.push(mqttEndpointValidation.value.error)
    }
    return missing
  })

  const canConnectMqtt = computed(() => mqttConnectMissingPreconditions.value.length === 0)
  const canStartUdp = computed(() => udpValidation.value.ok)
  const canSaveOffline = computed(() => mqttEndpointValidation.value.ok && udpValidation.value.ok)
  const canConfirmConfig = computed(
    () =>
      derivedOperatorIdentity.value !== null &&
      mqttEndpointValidation.value.ok &&
      udpValidation.value.ok
  )

  const shouldAutoConnectMqttOnStartup = computed(
    () =>
      loadSource.value === 'persisted-v1' &&
      !isMqttDirty.value &&
      !isIdentityDirty.value &&
      !isRuleDirty.value &&
      savedConfig.confirmed &&
      savedConfig.confirmedRuleId === savedConfig.activeRuleId &&
      Boolean(savedConfig.byRule[savedConfig.activeRuleId]?.confirmedPosition) &&
      resolveMqttEndpoint({
        brokerUrl: savedConfig.common.mqtt.brokerUrl,
        port: savedConfig.common.mqtt.port
      }).ok
  )

  const stepStates = computed<Record<WizardStepKey, WizardStepStatus>>(() => {
    const idRecord = derivedOperatorIdentity.value
    const mqttValid = mqttEndpointValidation.value.ok
    const udpValid = udpValidation.value.ok

    const identityMissing: string[] = []
    if (!idRecord) {
      identityMissing.push(
        activeRuleEvaluation.value.errors.roleKey ??
          `尚未选择 ${activeRule.value.label} 的可连接操控岗位`
      )
    }

    const confirmMissing: string[] = [
      ...identityMissing,
      ...(mqttValid ? [] : [mqttEndpointValidation.value.error]),
      ...(udpValid ? [] : [udpValidation.value.error])
    ]

    return {
      rule: {
        key: 'rule',
        valid: isValidCompetitionRuleId(draft.activeRuleId, ruleManager.registry),
        dirty: isRuleDirty.value,
        missingPreconditions: [],
        summary: activeRule.value.label
      },
      identity: {
        key: 'identity',
        valid: idRecord !== null,
        dirty: isIdentityDirty.value,
        missingPreconditions: identityMissing,
        summary: idRecord ? `${idRecord.displayLabel} (ID ${idRecord.clientId})` : '未选择有效操控岗位'
      },
      mqtt: {
        key: 'mqtt',
        valid: mqttValid,
        dirty: isMqttDirty.value,
        missingPreconditions: mqttConnectMissingPreconditions.value,
        summary: mqttValid
          ? mqttEndpointValidation.value.brokerUrl
          : `地址无效：${mqttEndpointValidation.value.error}`
      },
      udp: {
        key: 'udp',
        valid: udpValid,
        dirty: isUdpDirty.value,
        missingPreconditions: udpValid ? [] : [udpValidation.value.error],
        summary: udpValid
          ? `${udpValidation.value.snapshot.host}:${udpValidation.value.snapshot.port} (${udpValidation.value.snapshot.codec})`
          : `参数无效：${udpValidation.value.error}`
      },
      confirm: {
        key: 'confirm',
        valid: confirmMissing.length === 0 && isConfirmedForCurrentDraft.value,
        dirty: hasUnsavedChanges.value || !isConfirmedForCurrentDraft.value,
        missingPreconditions: confirmMissing,
        summary: isConfirmedForCurrentDraft.value
          ? '配置已确认'
          : confirmMissing.length > 0
            ? `缺少 ${confirmMissing.length} 项前置条件`
            : '待确认草稿'
      }
    }
  })

  // ==================== Mutation Actions ====================

  function selectRule(nextRuleId: CompetitionRuleId): boolean {
    if (!isValidCompetitionRuleId(nextRuleId, ruleManager.registry)) {
      throw new Error(`Unsupported competition rule: ${String(nextRuleId)}`)
    }
    if (draft.activeRuleId === nextRuleId && ruleManager.state.activeRuleId === nextRuleId) {
      return false
    }

    configEpoch.value += 1
    draft.activeRuleId = nextRuleId
    const targetBucket = ensureRuleDraftBucket(nextRuleId)

    // Re-validate ONLY the target rule's identity; preserve common MQTT/UDP/display untouched!
    const validatedPos = targetBucket.confirmedPosition
      ? validateOperatorPositionForRule(nextRuleId, targetBucket.confirmedPosition, ruleManager.registry)
      : deriveOperatorIdentityFromSlots(
          targetBucket.team,
          targetBucket.roleKey,
          ruleManager.getRule(nextRuleId)!.operatorRoleSlots,
          ruleManager.getRule(nextRuleId)!.parseClientId
        )
        ? {
            ruleId: nextRuleId,
            ...deriveOperatorIdentityFromSlots(
              targetBucket.team,
              targetBucket.roleKey,
              ruleManager.getRule(nextRuleId)!.operatorRoleSlots,
              ruleManager.getRule(nextRuleId)!.parseClientId
            )!
          }
        : null

    targetBucket.confirmedPosition = validatedPos
    targetBucket.roleKey = validatedPos?.roleKey ?? ''

    // Reuse existing competitionRuleManager switching (triggers sessionEpoch++ and MQTT teardown!)
    ruleManager.selectCompetitionRule(nextRuleId)
    if (validatedPos) {
      ruleManager.selectOperatorPosition(validatedPos.team, validatedPos.roleKey, nextRuleId)
    } else {
      ruleManager.clearOperatorPosition(nextRuleId)
    }
    return true
  }

  function updateRuleField(key: string, value: unknown): void {
    const rule = activeRule.value
    const bucket = ensureRuleDraftBucket(rule.id)

    if (key === 'team') {
      if (value !== 'red' && value !== 'blue') return
      configEpoch.value += 1
      bucket.team = value
      ruleManager.setDraftTeam(value, rule.id)
      if (bucket.roleKey) {
        const derived = deriveOperatorIdentityFromSlots(
          value,
          bucket.roleKey,
          rule.operatorRoleSlots,
          rule.parseClientId
        )
        if (derived) {
          bucket.confirmedPosition = { ruleId: rule.id, ...derived }
          ruleManager.selectOperatorPosition(value, bucket.roleKey, rule.id)
        } else {
          bucket.confirmedPosition = null
          ruleManager.clearOperatorPosition(rule.id)
        }
      }
      return
    }

    if (key === 'roleKey') {
      configEpoch.value += 1
      const roleKey = typeof value === 'string' ? value : ''
      bucket.roleKey = roleKey
      const derived = deriveOperatorIdentityFromSlots(
        bucket.team,
        roleKey,
        rule.operatorRoleSlots,
        rule.parseClientId
      )
      if (derived) {
        bucket.confirmedPosition = { ruleId: rule.id, ...derived }
        ruleManager.selectOperatorPosition(bucket.team, roleKey, rule.id)
      } else {
        bucket.confirmedPosition = null
        ruleManager.clearOperatorPosition(rule.id)
      }
      return
    }

    if (key === 'viewRobotName') {
      if (typeof value === 'string') {
        bucket.viewRobotName = value
      }
      return
    }

    const fieldDef = rule.configSchema.fields.find(f => f.key === key && f.section === 'custom-settings')
    if (
      fieldDef &&
      (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    ) {
      bucket.ruleOptions = {
        ...bucket.ruleOptions,
        [key]: value
      }
    }
  }

  function updateMqttHost(rawHost: string): void {
    if (rawHost !== draft.common.mqtt.host) runtimeMqttPassword.value = ''
    draft.common.mqtt.host = rawHost
    const hostRes = validateMqttHost(rawHost)
    const portRes = validateMqttPort(draft.common.mqtt.port)
    if (hostRes.ok && portRes.ok) {
      draft.common.mqtt.brokerUrl = formatMqttBrokerUrl(hostRes.host, portRes.port)
    }
    // IMPORTANT: Never write MQTT host into draft.common.udp.sourceHost!
  }

  function updateMqttPort(rawPort: number | string): void {
    if (String(rawPort) !== String(draft.common.mqtt.port)) runtimeMqttPassword.value = ''
    draft.common.mqtt.port = rawPort
    const portRes = validateMqttPort(rawPort)
    const hostRes = validateMqttHost(draft.common.mqtt.host)
    if (portRes.ok && hostRes.ok && parseMqttBrokerUrl(draft.common.mqtt.brokerUrl, rawPort).ok) {
      draft.common.mqtt.brokerUrl = formatMqttBrokerUrl(hostRes.host, portRes.port)
    }
  }

  function updateMqttBrokerUrl(rawUrl: string): void {
    if (rawUrl !== draft.common.mqtt.brokerUrl) runtimeMqttPassword.value = ''
    draft.common.mqtt.brokerUrl = rawUrl
    const parsed = parseMqttBrokerUrl(rawUrl, draft.common.mqtt.port)
    if (parsed.ok) {
      draft.common.mqtt.host = parsed.host
      draft.common.mqtt.port = parsed.port
    }
  }

  function updateMqttUsername(username: string): void {
    if (username !== draft.common.mqtt.username) runtimeMqttPassword.value = ''
    draft.common.mqtt.username = username
  }

  function updateUdpDraft(patch: Partial<DraftUdpConfig>): void {
    draft.common.udp = {
      ...draft.common.udp,
      ...patch
    }
  }

  function updateDisplayDraft(patch: Partial<PersistedDisplayCommonConfig>): void {
    draft.common.display = {
      ...draft.common.display,
      ...patch,
      videoZoom:
        patch.videoZoom !== undefined ? clampZoom(patch.videoZoom) : draft.common.display.videoZoom
    }
  }

  function buildValidatedUdpSnapshot():
    | { ok: true; snapshot: ValidatedUdpSnapshot }
    | { ok: false; error: string; fieldErrors: Record<string, string> } {
    return resolveUdpSnapshot({
      host: draft.common.udp.host,
      sourceHost: draft.common.udp.sourceHost,
      port: draft.common.udp.port,
      bufferSize: draft.common.udp.bufferSize,
      codec: draft.common.udp.codec,
      renderer: draft.common.udp.renderer
    })
  }

  function buildPersistedSnapshot(markConfirmed: boolean): {
    ok: true
    persisted: PersistedSetupConfigV1
  } | {
    ok: false
    error: string
  } {
    const mqttRes = mqttEndpointValidation.value
    if (!mqttRes.ok) {
      return { ok: false, error: mqttRes.error }
    }
    const udpRes = udpValidation.value
    if (!udpRes.ok) {
      return { ok: false, error: udpRes.error }
    }
    if (markConfirmed && !derivedOperatorIdentity.value) {
      return {
        ok: false,
        error:
          activeRuleEvaluation.value.errors.roleKey ??
          `请先选择 ${activeRule.value.label} 的有效操控身份再确认配置`
      }
    }

    const nextByRule: Record<string, PersistedRuleConfig> = {}
    for (const rule of ruleManager.registeredRules.value) {
      const bucket = ensureRuleDraftBucket(rule.id)
      const derived = deriveOperatorIdentityFromSlots(
        bucket.team,
        bucket.roleKey,
        rule.operatorRoleSlots,
        rule.parseClientId
      )
      nextByRule[rule.id] = {
        team: bucket.team,
        roleKey: derived?.roleKey ?? '',
        confirmedPosition: derived ? { ruleId: rule.id, ...derived } : null,
        viewRobotName: bucket.viewRobotName,
        ruleOptions: sanitizeRuleOptionsForRule(rule, bucket.ruleOptions)
      }
    }

    const prevPos = savedConfig.byRule[draft.activeRuleId]?.confirmedPosition
    const nextPos = nextByRule[draft.activeRuleId]?.confirmedPosition
    const mqttUnchanged =
      savedConfig.common.mqtt.brokerUrl === mqttRes.brokerUrl &&
      savedConfig.common.mqtt.username === draft.common.mqtt.username.trim()
    const identityUnchanged =
      Boolean(prevPos && nextPos) &&
      prevPos?.clientId === nextPos?.clientId &&
      prevPos?.roleKey === nextPos?.roleKey &&
      prevPos?.team === nextPos?.team
    const keepConfirmed =
      markConfirmed ||
      (savedConfig.confirmed &&
        savedConfig.confirmedRuleId === draft.activeRuleId &&
        mqttUnchanged &&
        identityUnchanged &&
        Boolean(nextPos))

    const persisted: PersistedSetupConfigV1 = {
      version: SETUP_CONFIG_SCHEMA_VERSION,
      activeRuleId: draft.activeRuleId,
      confirmed: keepConfirmed,
      confirmedRuleId: keepConfirmed ? draft.activeRuleId : null,
      confirmedAt: markConfirmed
        ? new Date().toISOString()
        : keepConfirmed
          ? savedConfig.confirmedAt
          : null,
      common: {
        mqtt: {
          host: mqttRes.host,
          port: mqttRes.port,
          brokerUrl: mqttRes.brokerUrl,
          username: draft.common.mqtt.username.trim()
        },
        udp: {
          videoSource: draft.common.udp.videoSource,
          host: udpRes.snapshot.host,
          sourceHost: udpRes.snapshot.sourceHost,
          port: udpRes.snapshot.port,
          bufferSize: udpRes.snapshot.bufferSize,
          codec: udpRes.snapshot.codec,
          renderer: udpRes.snapshot.renderer,
          selectedCameraId: draft.common.udp.selectedCameraId,
          videoFilePath: draft.common.udp.videoFilePath
        },
        display: {
          ...draft.common.display,
          videoZoom: clampZoom(draft.common.display.videoZoom)
        }
      },
      byRule: nextByRule
    }

    return { ok: true, persisted }
  }

  function saveDraftOffline(): { ok: true } | { ok: false; error: string } {
    const built = buildPersistedSnapshot(false)
    if (!built.ok) return built
    const error = writePersistedToStorage(built.persisted)
    if (error) return { ok: false, error }
    assignPersistedToReactive(built.persisted)
    loadSource.value = 'persisted-v1'
    return { ok: true }
  }

  function confirmConfig(): { ok: true } | { ok: false; error: string } {
    const built = buildPersistedSnapshot(true)
    if (!built.ok) return built
    const error = writePersistedToStorage(built.persisted)
    if (error) return { ok: false, error }
    assignPersistedToReactive(built.persisted)
    loadSource.value = 'persisted-v1'
    return { ok: true }
  }

  function discardDraftChanges(): void {
    configEpoch.value += 1
    if (isMqttDirty.value) runtimeMqttPassword.value = ''
    assignPersistedToReactive(savedConfig)
    applyRuleManagerFromConfig(savedConfig)
  }

  function dismissRecoveryNotice(index: number): void {
    recoveryNotices.value.splice(index, 1)
  }

  function isConfigEpochCurrent(epoch: number): boolean {
    return configEpoch.value === epoch
  }

  // Initial load on store creation
  load()

  return {
    configEpoch,
    loadSource,
    recoveryNotices,
    runtimeMqttPassword,
    savedConfig,
    draft,
    activeRule,
    activeRuleDraft,
    activeRuleSaved,
    activeRuleSchemaValues,
    activeRuleEvaluation,
    derivedOperatorIdentity,
    mqttHostValidation,
    mqttPortValidation,
    mqttEndpointValidation,
    udpValidation,
    stepStates,
    isRuleDirty,
    isIdentityDirty,
    isMqttDirty,
    isUdpDirty,
    hasUnsavedChanges,
    isConfirmedForCurrentDraft,
    mqttConnectMissingPreconditions,
    canConnectMqtt,
    canStartUdp,
    canSaveOffline,
    canConfirmConfig,
    shouldAutoConnectMqttOnStartup,
    load,
    selectRule,
    updateRuleField,
    updateMqttHost,
    updateMqttPort,
    updateMqttBrokerUrl,
    updateMqttUsername,
    updateUdpDraft,
    updateDisplayDraft,
    buildValidatedUdpSnapshot,
    saveDraftOffline,
    confirmConfig,
    discardDraftChanges,
    dismissRecoveryNotice,
    isConfigEpochCurrent
  }
}

export type SetupConfigStore = ReturnType<typeof createSetupConfigStore>

export const setupConfigStore = createSetupConfigStore()
