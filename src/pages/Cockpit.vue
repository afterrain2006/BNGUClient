<script setup lang="ts">
import {
  ref,
  reactive,
  onMounted,
  onUnmounted,
  computed,
  onActivated,
  onDeactivated,
  nextTick,
  watch,
  type Component
} from 'vue'
import { storeToRefs } from 'pinia'
import HudPanel from '@/ui/hud/HudPanel.vue'
import VideoSourceManager from '@/ui/settings/VideoSourceManager.vue'
import RobotStateManager from '@/ui/cockpit/RobotStateManager.vue'
import CrosshairSettings, { type CrosshairConfig } from '@/ui/settings/CrosshairSettings.vue'
import AmmoPurchaseMenu from '@/ui/control/AmmoPurchaseMenu.vue'
import RemoteAmmoPurchaseMenu from '@/ui/control/RemoteAmmoPurchaseMenu.vue'
import RoboControl from '@/ui/control/RoboControl.vue'
import { neutralOperatorInput, type OperatorInput } from '@core/contracts/OperatorInput'
import CockpitOverlay from '@/ui/cockpit/CockpitOverlay.vue'
import { createClientControlOutput } from '@/app/clientControlOutput'
import { useFreshnessClock } from '@/telemetry/useFreshnessClock'
import RobotActionHint from '@/ui/control/RobotActionHint.vue'
import VehicleAttitude from '@/ui/hud/widgets/VehicleAttitude.vue'
import PitchIndicator from '@/ui/hud/widgets/PitchIndicator.vue'
import WeaponStatus from '@/ui/hud/widgets/WeaponStatus.vue'
import MqttCommandPanel from '@/ui/control/MqttCommandPanel.vue'
import HudContextMenu from '@/ui/hud/HudContextMenu.vue'
import ModuleStatus from '@/ui/hud/widgets/ModuleStatus.vue'
import DrawingLayer from '@/ui/hud/DrawingLayer.vue'
import PanelWidgetContainer from '@/ui/hud/PanelWidgetContainer.vue'
import MiniMap from '@/ui/hud/widgets/MiniMap.vue'
import MessageWindow from '@/ui/messages/MessageWindow.vue'
import MessageList from '@/ui/messages/MessageList.vue'
import ViewportFrame from '@/ui/hud/widgets/ViewportFrame.vue'
import VideoZoomStatus from '@/ui/hud/widgets/VideoZoomStatus.vue'
import RoboModeSettings from '@/ui/settings/RoboModeSettings.vue'
import DashboardConfigManager from '@/ui/settings/DashboardConfigManager.vue'
import type { DashboardLayoutConfig } from '@/ui/settings/DashboardConfigManager.vue'

// 导入 Pinia Store
import { useDashboardStore } from '@/state'
import { useHudTemplatesStore } from '@/state/ui/hud-templates'
import { useTelemetryView } from '@/telemetry/useTelemetryView'
import { useRobotSelectionStore } from '@/state/ui/robotSelectionStore'
import { useConnectionStore } from '@/state/telemetry/connectionStore'
import { competitionRuleManager } from '@/app/competitionRules'
import { mqttSessionController } from '@/app/rm2026RuleLifecycle'
import { panelRegistry } from '@/state/ui/panels' // 面板注册表，用于获取实时位置

// 导入类型和常量
import type { UdpStats } from '@/config/types'
import {
  VIDEO_CONSTRAINTS,
  RING_RADIUS
} from '@/config/defaults'

// ==================== Pinia Store ====================
const props = withDefaults(defineProps<{
  interactionBlocked?: boolean
  focusMode?: boolean
  workbenchMode?: boolean
  customHudMode?: boolean
}>(), { interactionBlocked: false, focusMode: false, workbenchMode: false, customHudMode: false })

const store = useDashboardStore()
const telemetry = useTelemetryView()
const robotSelection = useRobotSelectionStore()
const connectionStore = useConnectionStore()
const activeRule = computed(() => competitionRuleManager.activeRule.value)
const activeOperatorPosition = computed(() => competitionRuleManager.activeOperatorPosition.value)
const mqttRuleSwitchNotice = computed({
  get: () => mqttSessionController.state.switchNotice,
  set: (val: string) => {
    mqttSessionController.state.switchNotice = val
  }
})
const mqttTeardownInProgress = computed(() => mqttSessionController.state.teardownInProgress)

// 使用 storeToRefs 解构响应式状态（保持 ref 特性）
const {
  // UI 状态
  isSettingsVisible,
  isCrosshairSettingsVisible,
  isAmmoPurchaseVisible,
  isRemoteAmmoPurchaseVisible,
  activeTab,
  isHudInteractive,
  // 视频状态
  videoStatus,
  cameraStatus,
  videoSource,
  videoFilePath,
  selectedCameraId,
  isConnecting,
  wasConnected,
  videoSize,
  // 绘图模式
  isDrawingMode,
  // 调试模式
  isDebugMode,
  // UDP 状态
  udpStreamStatus,
  udpStats,
  // MQTT 状态
  mqttStatus,
  mqttStats,
  useLocalBroker,
  localBrokerPort,
  localBrokerStatus,
  // 机器人状态
  robotTypes,
  selectedRobot,
  remainingAmmo,
  exchangeableAmmo,
} = storeToRefs(store)

// 计算属性直接从 store 获取
// 注意: 直接解构 computed 会失去响应性，需要通过包装保持响应式
const { selectedTeam } = store

const udpConfig = computed({
  get: () => store.udpConfig,
  set: (val) => {
    store.udpConfig = val
  }
})
const mqttConfig = computed({
  get: () => store.mqttConfig,
  set: (val) => {
    store.mqttConfig = val
  }
})

// 网络配置（本地保留，不在 store 中）
const ipAddress = ref('127.0.0.1')
const mqttNeedsManualReconnect = computed({
  get: () => mqttSessionController.state.needsManualReconnect,
  set: (val: boolean) => {
    mqttSessionController.state.needsManualReconnect = val
  }
})
let mqttAutoConnectAttempted = false
const mqttActiveClientId = ref<string | null>(null)

function markMqttEndpointChanged(reason: string): void {
  console.log(`[MQTT] Endpoint changed (${reason}); manual reconnect required`)
  mqttSessionController.markEndpointChanged(reason)
}

function parseBrokerUrlParts(brokerUrl: string): { scheme: string; host: string; port: number } {
  const match = brokerUrl.trim().match(/^([a-z]+):\/\/([^:\/]+)(?::(\d+))?/i)
  return {
    scheme: match?.[1] || 'mqtt',
    host: match?.[2] || '127.0.0.1',
    port: match?.[3] ? parseInt(match[3], 10) : mqttConfig.value.port || 3333
  }
}

function buildBrokerUrl(host: string, port: number, scheme: string): string {
  return `${scheme}://${host}:${port}`
}

watch(
  () => mqttConfig.value.brokerUrl,
  (brokerUrl) => {
    const { host, port } = parseBrokerUrlParts(brokerUrl)

    if (host && host !== ipAddress.value) {
      ipAddress.value = host
    }

    if (mqttConfig.value.port !== port) {
      mqttConfig.value = {
        ...mqttConfig.value,
        port
      }
    }
  },
  { immediate: true }
)

watch(
  () => mqttConfig.value.port,
  (port, previousPort) => {
    if (!port) return

    const { scheme, host } = parseBrokerUrlParts(mqttConfig.value.brokerUrl)
    const nextBrokerUrl = buildBrokerUrl(host || ipAddress.value || '127.0.0.1', port, scheme)

    if (mqttConfig.value.brokerUrl !== nextBrokerUrl) {
      mqttConfig.value = {
        ...mqttConfig.value,
        brokerUrl: nextBrokerUrl
      }
    }

    if (previousPort !== undefined && previousPort !== port) {
      markMqttEndpointChanged('port')
    }
  }
)

watch(
  ipAddress,
  (host, previousHost) => {
    const trimmedHost = host.trim()
    if (!trimmedHost) return

    const { scheme, port } = parseBrokerUrlParts(mqttConfig.value.brokerUrl)
    const nextBrokerUrl = buildBrokerUrl(trimmedHost, port || mqttConfig.value.port || 3333, scheme)

    if (mqttConfig.value.brokerUrl !== nextBrokerUrl) {
      mqttConfig.value = {
        ...mqttConfig.value,
        brokerUrl: nextBrokerUrl
      }
    }

    if ((udpConfig.value.sourceHost || '') !== trimmedHost) {
      udpConfig.value = {
        ...udpConfig.value,
        sourceHost: trimmedHost
      }
    }

    if (previousHost !== undefined && previousHost.trim() !== trimmedHost) {
      markMqttEndpointChanged('ip')
    }
  },
  { immediate: true }
)

// 车辆姿态数据（模拟数据，后续可从 MQTT/UDP 获取）
const chassisYaw = ref(45) // 底盘朝向角度
const gimbalYaw = ref(90) // 云台朝向角度
const gimbalPitch = ref(0) // 云台俯仰角度（正值为抬头，负值为低头）

// --- 机器人配置系统（由 RobotStateManager 组件管理，此处仅保留必要的引用）---
import type { RobotConfigFile, RobotConfigResult } from '@/config/robot-config'

const robotConfig = ref<RobotConfigFile | null>(null)
const currentRobotConfig = ref<RobotConfigResult | null>(null)

function getMqttClientIdForConnection(): string | undefined {
  const posClientId = activeOperatorPosition.value?.clientId
  const rawClientId = posClientId ?? mqttConfig.value.clientId.trim()
  if (!rawClientId) return undefined
  return activeRule.value.parseClientId(rawClientId) !== null ? rawClientId : undefined
}

watch(
  [activeRule, activeOperatorPosition],
  ([rule, position]) => {
    mqttConfig.value = {
      ...mqttConfig.value,
      clientId: position?.clientId ?? '',
      topics: [...rule.defaultMqttConfig.topics]
    }
  },
  { immediate: true }
)
// --- 结束 ---

// 准星配置（本地保留，UI 特定配置）
const crosshairConfig = ref<CrosshairConfig>({
  style: 'cross',
  color: '#00ff0d',
  outlineColor: '#000000',
  outlineThickness: 0,
  size: 12,
  thickness: 2,
  gap: 4,
  centerDot: false,
  centerDotSize: 2,
  dynamic: false,
  dynamicSplit: 5,
  opacity: 0.85
})

// ==================== 低血量屏幕效果 ====================
const HEALTH_STALE_MS = 3000
const healthFreshnessNow = useFreshnessClock()

/**
 * 计算当前机器人的血量百分比
 * 根据选择的队伍和机器人类型从 MQTT 数据中获取血量
 */
const currentRobotHealthPercentage = computed<number | null>(() => {
  const selectedId = telemetry.currentRobotId
  const robot = telemetry.getRobot(selectedId)
  if (
    !robot ||
    robot.healthUpdatedAt <= 0 ||
    robot.maxHealthUpdatedAt <= 0 ||
    robot.currentHealth === undefined ||
    robot.maxHealth === undefined ||
    healthFreshnessNow.value - robot.healthUpdatedAt > HEALTH_STALE_MS ||
    robot.maxHealth <= 0
  ) return null

  return (robot.currentHealth / robot.maxHealth) * 100
})

/**
 * 计算低血量渐晕的不透明度
 * 血量 > 50%: 不显示
 * 血量 25%-50%: 渐变显示 (0-0.3)
 * 血量 < 25%: 强烈显示 (0.3-0.6)
 */
const lowHealthVignetteOpacity = computed(() => {
  const healthPercent = currentRobotHealthPercentage.value

  if (healthPercent === null) return 0

  if (healthPercent >= 50) {
    return 0
  } else if (healthPercent >= 25) {
    // 25-50% 血量：线性插值 0 -> 0.3
    return ((50 - healthPercent) / 25) * 0.3
  } else {
    // 0-25% 血量：线性插值 0.3 -> 0.6
    return 0.3 + ((25 - healthPercent) / 25) * 0.3
  }
})

/**
 * 低血量脉搏动画触发条件（血量 < 25%）
 */
const isLowHealthCritical = computed(
  () => currentRobotHealthPercentage.value !== null && currentRobotHealthPercentage.value < 25
)

/**
 * 是否有任何菜单打开（用于禁用鼠标捕获）
 */
const isAnyMenuOpen = computed(
  () =>
    props.interactionBlocked ||
    isSettingsVisible.value ||
    isCrosshairSettingsVisible.value ||
    isAmmoPurchaseVisible.value ||
    isRemoteAmmoPurchaseVisible.value ||
    // 工程装配菜单打开时也需要释放鼠标捕获
    robotActionHintRef.value?.isAssemblyMenuOpen ||
    // 无人机飞镖瞄准时也需要释放鼠标捕获
    robotActionHintRef.value?.isDartTargeting
)

// 鼠标捕获状态
const isMouseCaptured = ref(false)
const controlArmed = ref(false)
const roboControlRef = ref<InstanceType<typeof RoboControl> | null>(null)

function armControl(): void {
  controlArmed.value = mqttSessionController.armControl()
}

function releaseControl(): void {
  controlArmed.value = false
  if (mqttSessionController.state.controlArmed) {
    mqttSessionController.releaseControl()
  }
  roboControlRef.value?.exitCapture()
}

function openSettings(tab: 'video' | 'network' | 'robot' | 'display'): void {
  releaseControl()
  activeTab.value = tab
  isSettingsVisible.value = true
}

function dismissOverlay(): boolean {
  if (recordingHotkeyAction.value) { recordingHotkeyAction.value = null; return true }
  if (renameModal.visible) { renameModal.visible = false; return true }
  if (contextMenu.value.visible) { closeContextMenu(); return true }
  if (robotActionHintRef.value?.dismissOverlay()) return true
  for (const visible of [isCrosshairSettingsVisible, isAmmoPurchaseVisible, isRemoteAmmoPurchaseVisible, isSettingsVisible]) {
    if (visible.value) { visible.value = false; return true }
  }
  if (isDrawingMode.value) { store.setDrawingMode(false); return true }
  if (isHudInteractive.value && !props.workbenchMode) { isHudInteractive.value = false; return true }
  return false
}

watch(() => props.workbenchMode, () => releaseControl(), { flush: 'sync' })
watch(() => [connectionStore.connected, connectionStore.activeClientId], () => releaseControl(), { flush: 'sync' })

defineExpose({ releaseControl, openSettings, dismissOverlay })

// 视频缩放状态
const MIN_ZOOM = 1.0 // 最小缩放（原始大小，不允许缩小）
const MAX_ZOOM = 10.0 // 最大缩放 10 倍
const ZOOM_STEP = 0.1 // 每次缩放步进，保留 1 位小数
const VIDEO_ZOOM_STORAGE_KEY = 'bnguclient.dashboard.videoZoom'
const GLOBAL_HOTKEY_STORAGE_KEY = 'bnguclient.dashboard.globalHotkeys'
const LEGACY_VIDEO_ZOOM_HOTKEY_STORAGE_KEY = 'bnguclient.dashboard.videoZoomHotkeys'

type GlobalHotkeyAction =
  | 'toggleSettings'
  | 'exitHudEdit'
  | 'crosshairSettings'
  | 'ammoPurchase'
  | 'remoteAmmoPurchase'
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomReset'

type GlobalHotkeys = Record<GlobalHotkeyAction, string>

const DEFAULT_GLOBAL_HOTKEYS: GlobalHotkeys = {
  toggleSettings: 'KeyP',
  exitHudEdit: 'Escape',
  crosshairSettings: 'F7',
  ammoPurchase: 'F8',
  remoteAmmoPurchase: 'KeyH',
  zoomIn: 'Equal',
  zoomOut: 'Minus',
  zoomReset: 'Delete'
}

const LEGACY_DEFAULT_ROBOT_CONFLICT_HOTKEYS: Partial<GlobalHotkeys> = {
  crosshairSettings: 'KeyE',
  ammoPurchase: 'KeyB'
}

const ROBOT_CONTROL_KEY_LABELS: Record<string, string> = {
  KeyW: 'W',
  KeyS: 'S',
  KeyA: 'A',
  KeyD: 'D',
  ShiftLeft: 'Shift',
  ShiftRight: 'Shift',
  ControlLeft: 'Ctrl',
  ControlRight: 'Ctrl',
  KeyQ: 'Q',
  KeyE: 'E',
  KeyR: 'R',
  KeyF: 'F',
  KeyG: 'G',
  KeyZ: 'Z',
  KeyX: 'X',
  KeyC: 'C',
  KeyV: 'V',
  KeyB: 'B'
}

const GLOBAL_HOTKEY_GROUPS: Array<{
  title: string
  actions: Array<{ action: GlobalHotkeyAction; label: string; description: string }>
}> = [
  {
    title: '界面',
    actions: [
      { action: 'toggleSettings', label: '设置菜单', description: '打开或关闭 P 键设置菜单' },
      { action: 'exitHudEdit', label: '退出 HUD 编辑', description: '关闭 HUD 编辑模式' },
      { action: 'crosshairSettings', label: '准星设置', description: '打开或关闭准星设置窗口' }
    ]
  },
  {
    title: '战斗',
    actions: [
      { action: 'ammoPurchase', label: '弹丸购买', description: '打开或关闭弹丸购买菜单' },
      { action: 'remoteAmmoPurchase', label: '远程补弹', description: '打开或关闭远程补弹菜单' }
    ]
  },
  {
    title: '图传',
    actions: [
      { action: 'zoomIn', label: '图传放大', description: '按 0.1 倍步进放大图传' },
      { action: 'zoomOut', label: '图传缩小', description: '按 0.1 倍步进缩小图传' },
      { action: 'zoomReset', label: '图传复位', description: '恢复到 1.0 倍' }
    ]
  }
]

function normalizeVideoZoom(value: number): number {
  if (!Number.isFinite(value)) return MIN_ZOOM
  const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value))
  return Math.round(clamped * 10) / 10
}

function loadSavedVideoZoom(): number {
  try {
    const saved = window.localStorage?.getItem(VIDEO_ZOOM_STORAGE_KEY)
    return normalizeVideoZoom(saved === null ? MIN_ZOOM : Number(saved))
  } catch {
    return MIN_ZOOM
  }
}

function saveVideoZoom(value: number): void {
  try {
    window.localStorage?.setItem(VIDEO_ZOOM_STORAGE_KEY, normalizeVideoZoom(value).toFixed(1))
  } catch (error) {
    console.warn('[Dashboard] Failed to save video zoom:', error)
  }
}

function normalizeGlobalHotkeys(value: unknown): GlobalHotkeys {
  const source = value && typeof value === 'object' ? (value as Partial<GlobalHotkeys>) : {}
  const normalizedSource = { ...source }
  ;(Object.entries(LEGACY_DEFAULT_ROBOT_CONFLICT_HOTKEYS) as Array<[GlobalHotkeyAction, string]>).forEach(
    ([action, legacyCode]) => {
      if (normalizedSource[action] === legacyCode) {
        delete normalizedSource[action]
      }
    }
  )

  return {
    ...DEFAULT_GLOBAL_HOTKEYS,
    ...Object.fromEntries(
      Object.entries(normalizedSource).filter(([, code]) => typeof code === 'string' && code.length > 0)
    )
  }
}

function loadSavedGlobalHotkeys(): GlobalHotkeys {
  try {
    const saved = window.localStorage?.getItem(GLOBAL_HOTKEY_STORAGE_KEY)
    if (saved) return normalizeGlobalHotkeys(JSON.parse(saved))

    const legacyZoom = window.localStorage?.getItem(LEGACY_VIDEO_ZOOM_HOTKEY_STORAGE_KEY)
    if (legacyZoom) {
      const legacy = JSON.parse(legacyZoom) as Partial<Record<'zoomIn' | 'zoomOut' | 'reset', string>>
      return normalizeGlobalHotkeys({
        zoomIn: legacy.zoomIn,
        zoomOut: legacy.zoomOut,
        zoomReset: legacy.reset
      })
    }
  } catch {
    // fallback below
  }
  return { ...DEFAULT_GLOBAL_HOTKEYS }
}

function saveGlobalHotkeys(value: GlobalHotkeys): void {
  try {
    window.localStorage?.setItem(GLOBAL_HOTKEY_STORAGE_KEY, JSON.stringify(normalizeGlobalHotkeys(value)))
  } catch (error) {
    console.warn('[Dashboard] Failed to save global hotkeys:', error)
  }
}

function formatHotkey(code: string): string {
  const robotKeyLabel = ROBOT_CONTROL_KEY_LABELS[code]
  if (robotKeyLabel) return robotKeyLabel
  if (code === 'Equal') return '+/='
  if (code === 'Minus') return '-'
  if (code === 'Delete') return 'Del'
  if (code === 'Escape') return 'Esc'
  if (code === 'Space') return 'Space'
  if (code.startsWith('Key')) return code.slice(3)
  if (code.startsWith('Digit')) return code.slice(5)
  if (code.startsWith('Numpad')) return `Num ${code.slice(6)}`
  if (code.startsWith('Arrow')) return code.replace('Arrow', '')
  return code.replace(/([a-z])([A-Z])/g, '$1 $2')
}

const videoZoom = ref(loadSavedVideoZoom()) // 缩放倍率，1.0 为原始大小
const videoZoomText = computed(() => `${videoZoom.value.toFixed(1)}x`)
const globalHotkeys = ref<GlobalHotkeys>(loadSavedGlobalHotkeys())
const recordingHotkeyAction = ref<GlobalHotkeyAction | null>(null)

const controlOutput = createClientControlOutput()
const stopControlConnectionWatch = watch(
  () => [connectionStore.connected, connectionStore.activeClientId] as const,
  ([connected, clientId]) => controlOutput.sender.setConnection(connected ? clientId : null),
  { immediate: true, flush: 'sync' }
)

const stopSessionConnectionSub = mqttSessionController.onConnectionStateChange((snapshot) => {
  mqttStatus.value = snapshot.status
  mqttActiveClientId.value = snapshot.connected ? snapshot.activeClientId : null
})

const stopSessionInvalidateSub = mqttSessionController.onInvalidateSessionData(() => {
  store.clearMqttMessages()
})

const stopSessionReleaseControlSub = mqttSessionController.onReleaseControl(() => {
  controlArmed.value = false
  roboControlRef.value?.exitCapture()
  controlOutput.sender.setConnection(null)
})

// 视频状态（本地 DOM 引用）
const videoEl = ref<HTMLVideoElement | null>(null)
const tabsContentEl = ref<HTMLDivElement | null>(null)
const robotStateRef = ref<InstanceType<typeof RobotStateManager> | null>(null)
const dashboardConfigRef = ref<InstanceType<typeof DashboardConfigManager> | null>(null)
const robotActionHintRef = ref<InstanceType<typeof RobotActionHint> | null>(null)
const cameraDevices = ref<MediaDeviceInfo[]>([])

// 本地摄像头流
let localStream: MediaStream | null = null

// 子组件 video-connected 事件回调：更新父级状态
function handleVideoConnected(connected: boolean): void {
  wasConnected.value = connected
  if (connected) {
    cameraStatus.value =
      videoSource.value === 'camera'
        ? '摄像头 (直连)'
        : videoSource.value === 'file'
          ? '视频文件播放中'
          : `UDP (${udpConfig.value.port})`
  } else {
    cameraStatus.value = '未连接'
  }
}

// ==================== RobotStateManager 事件处理 ====================
// 注意: 子组件现在直接同步状态到 Pinia store

/**
 * 处理机器人配置加载事件
 */
function handleRobotConfigLoaded(config: RobotConfigResult | null): void {
  currentRobotConfig.value = config
  console.log('[Dashboard] 机器人配置已加载:', config?.type)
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

function enqueueUdpRenderFrame(frame: UdpFramePacket): void {
  if (latestUdpRenderFrame) {
    udpStats.value.droppedOldFrames = (udpStats.value.droppedOldFrames ?? 0) + 1
  }

  latestUdpRenderFrame = frame

  if (udpRenderPumpScheduled) {
    return
  }

  udpRenderPumpScheduled = true
  requestAnimationFrame(() => {
    udpRenderPumpScheduled = false
    void drainLatestUdpRenderFrame()
  })
}

async function drainLatestUdpRenderFrame(): Promise<void> {
  if (udpRenderPumpRunning) {
    return
  }

  udpRenderPumpRunning = true

  try {
    while (latestUdpRenderFrame) {
      const frame = latestUdpRenderFrame
      latestUdpRenderFrame = null
      await processReceivedFrame(frame.data, frame.info)
    }
  } finally {
    udpRenderPumpRunning = false

    if (latestUdpRenderFrame) {
      enqueueUdpRenderFrame(latestUdpRenderFrame)
    }
  }
}

/**
 * 处理机器人选择变化
 */
function handleRobotChange(robotName: string): void {
  selectedRobot.value = robotName
  void robotSelection.selectRobot(robotName)
  console.log('[Dashboard] 机器人选择已更新:', robotName)
}

// ==================== 摄像头设备管理 ====================
/**
 * 加载并枚举摄像头设备
 */
async function loadCameraDevices(): Promise<void> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices()
    cameraDevices.value = devices.filter((d) => d.kind === 'videoinput')

    // 自动选择第一个物理摄像头（过滤虚拟摄像头）
    if (cameraDevices.value.length > 0 && !selectedCameraId.value) {
      const virtualKeywords = ['virtual', 'obs', 'eshare', 'snap camera']
      const physicalCamera = cameraDevices.value.find(
        (d) => !virtualKeywords.some((keyword) => d.label.toLowerCase().includes(keyword))
      )
      selectedCameraId.value = physicalCamera?.deviceId || cameraDevices.value[0].deviceId
    }

    console.log(
      `[Dashboard] 加载摄像头设备: 共 ${cameraDevices.value.length} 个`,
      cameraDevices.value.map((d) => ({ id: d.deviceId.slice(0, 12), label: d.label }))
    )
  } catch (error) {
    console.error('[Dashboard] 加载摄像头设备失败:', error)
    cameraDevices.value = []
  }
}

// ==================== 真实遥测热量 ====================

/**
 * 热量百分比 (0-1)
 */
const heatPercent = computed(() => {
  const robot = telemetry.getRobot(telemetry.currentRobotId)
  if (robot?.currentHeat === undefined || robot.maxHeat === undefined || robot.maxHeat <= 0) return 0
  return Math.max(0, Math.min(1, robot.currentHeat / robot.maxHeat))
})

/**
 * 根据热量动态计算环形颜色 (绿 -> 红)
 */
const ringColor = computed(() => {
  const t = heatPercent.value
  const r = Math.round(34 + (239 - 34) * t) // 34 -> 239
  const g = Math.round(197 + (68 - 197) * t) // 197 -> 68
  const b = Math.round(94 + (68 - 94) * t) // 94 -> 68
  return `rgb(${r}, ${g}, ${b})`
})

/**
 * 环形周长
 */
const ringCircumference = 2 * Math.PI * RING_RADIUS

// ==================== 摄像头采集 ====================
/**
 * 获取媒体流（摄像头）
 */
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

  console.log('[Dashboard] getUserMedia 约束:', constraints)
  const stream = await navigator.mediaDevices.getUserMedia(constraints)

  // 记录实际获取的设备信息
  const videoTrack = stream.getVideoTracks()[0]
  if (videoTrack) {
    const settings = videoTrack.getSettings()
    console.log('[Dashboard] 摄像头设置:', {
      label: videoTrack.label,
      width: settings.width,
      height: settings.height,
      deviceId: settings.deviceId
    })
  }

  return stream
}

/**
 * 清理视频流和相关资源
 */
function cleanup(): void {
  // 性能优化：清理时停止模拟
  // 状态模拟由 RobotStateManager 组件内部管理


  // 停止所有媒体轨道
  if (localStream) {
    localStream.getTracks().forEach((track) => {
      track.stop()
      console.log(`[Dashboard] 停止媒体轨道: ${track.kind}`)
    })
    localStream = null
  }

  // 停止 UDP 视频流
  stopUdpStream()

  // 清空视频元素
  if (videoEl.value) {
    const video = videoEl.value
    video.srcObject = null
    video.src = ''
    video.poster = ''
  }

  console.log('[Dashboard] 视频资源已清理')
}

// ==================== UDP 图传相关 ====================
let udpCleanupHandler: (() => void) | null = null
let udpStatsCleanupHandler: (() => void) | null = null
let udpFpsTimer: number | null = null
let udpFrameCountForFps = 0
let udpBytesReceived = 0
let udpFpsStartTime = 0

// UDP Canvas -> 直接显示（绕过 captureStream + <video>，消除同步/合成开销）
const udpCanvasEl = ref<HTMLCanvasElement | null>(null)
let udpCanvasCtx: CanvasRenderingContext2D | null = null
let udpMediaStream: MediaStream | null = null
let pendingUdpImage: HTMLImageElement | null = null // 复用 Image 对象减少 GC
const udpDirectCanvasActive = ref(false)
const udpBackendMjpegActive = ref(false)
const udpNativeActive = ref(false)
const videoAreaEl = ref<HTMLElement | null>(null)
let nativeResizeObserver: ResizeObserver | null = null
let nativeViewportAnimation = 0
let benchmarkAnimation = 0
let benchmarkMode = false
let benchmarkNativeCleanup: (() => void) | null = null

async function startNativeBenchmark(): Promise<void> {
  let sequence = -1
  let last = -1
  benchmarkNativeCleanup = await window.api.udpStream.onBenchmarkNativeFrame((value: number) => { sequence = value })
  const sample = () => {
    if (!benchmarkMode || !udpNativeActive.value) return
    if (sequence >= 0 && sequence !== last) {
      last = sequence
      void window.api.udpStream.recordBenchmarkFrame(sequence, Date.now())
    }
    benchmarkAnimation = requestAnimationFrame(sample)
  }
  benchmarkAnimation = requestAnimationFrame(sample)
}

async function syncNativeViewport(): Promise<void> {
  if (!udpNativeActive.value || !videoAreaEl.value) return
  const rect = videoAreaEl.value.getBoundingClientRect()
  const ratio = window.devicePixelRatio || 1
  await window.api.udpStream.setNativeViewport({
    x: Math.round(rect.x * ratio), y: Math.round(rect.y * ratio),
    width: Math.max(1, Math.round(rect.width * ratio)), height: Math.max(1, Math.round(rect.height * ratio)),
    zoom: videoZoom.value, visible: true
  })
}
function scheduleNativeViewport(): void {
  cancelAnimationFrame(nativeViewportAnimation)
  nativeViewportAnimation = requestAnimationFrame(() => { void syncNativeViewport().catch(console.error) })
}
watch([udpNativeActive, videoZoom], () => {
  document.documentElement.classList.toggle('native-video-active', udpNativeActive.value)
  scheduleNativeViewport()
})

// Enabled only by the local benchmark launcher. Reads the test clip's frame
// number after browser JPEG decode; never runs during normal video reception.
function startMjpegBenchmark(): void {
  const canvas = document.createElement('canvas')
  canvas.width = 800; canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  let last = -1
  const sample = () => {
    if (!benchmarkMode || !udpBackendMjpegActive.value || !ctx) return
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
          void window.api.udpStream.recordBenchmarkFrame(sequence, Date.now())
        }
      }
    }
    benchmarkAnimation = requestAnimationFrame(sample)
  }
  benchmarkAnimation = requestAnimationFrame(sample)
}
const udpMjpegImageEl = ref<HTMLImageElement | null>(null)
const udpMjpegStreamUrl = ref('')
type UdpFrameInfoLike = {
  type: string
  isKeyframe: boolean
  width?: number
  height?: number
}
type UdpFramePayload = BufferSource
type UdpFramePacket = {
  data: UdpFramePayload
  info: UdpFrameInfoLike
}

type UdpCodecPreference = 'auto' | 'mjpeg' | 'h264' | 'h265'
type ActiveUdpCodec = Exclude<UdpCodecPreference, 'auto'>
type UdpActualFrameType = 'jpeg' | 'h264' | 'h265' | 'unknown'
type UdpCodecOption = { value: UdpCodecPreference; label: string; disabled?: boolean }
type DecodeCapabilities = {
  nativeVideoAvailable?: boolean
  nativeDecodeAvailable?: boolean
  gpuDecodeAvailable?: boolean
  backendFfmpegAvailable?: boolean
  internalFfmpegAvailable?: boolean
  strategy?: string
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

let latestUdpRenderFrame: UdpFramePacket | null = null
let udpRenderPumpRunning = false
let udpRenderPumpScheduled = false
const UDP_FRAME_LOG_ENABLED = false
let activeUdpCodec: ActiveUdpCodec | null = null
let lastUdpCodecDecisionReason = ''
let decodeCapabilitiesPromise: Promise<DecodeCapabilities | null> | null = null
let hasWarnedUnsupportedH264Selection = false
let lastCompressedFrameDropLogAt = 0
let udpStatsPollTimer: number | null = null
let lastUdpStatsSampleAt = 0
let lastUdpStatsSampleBytes = 0
let lastUdpStatsSampleFrames = 0

type UdpStatsEventPayload = {
  fps?: number
  bytesPerSecond?: number
  stats?: Partial<UdpStats>
}

// 前端压缩视频解码已移除；UDP 视频统一交给后端解码/MJPEG 流显示。

// 编码类型选项
const codecOptions = computed<UdpCodecOption[]>(() => [
  { value: 'auto', label: '自动检测' },
  { value: 'mjpeg', label: 'MJPEG' },
  { value: 'h264', label: 'H.264（前端解码已移除）', disabled: true },
  { value: 'h265', label: 'H.265（官方图传）' }
])

watch(() => udpConfig.value.renderer, value => {
  if (!value) udpConfig.value.renderer = 'auto'
}, { immediate: true })

watch(
  () => udpConfig.value.codec,
  (codec, previousCodec) => {
    if (codec === 'h264') {
      forceUnsupportedUdpCodecToMjpeg(previousCodec === undefined ? 'init' : 'select')
    }
  },
  { immediate: true }
)

function findAnnexBStartCode(bytes: Uint8Array, from: number): { index: number; length: number } | null {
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

function nextAnnexBNal(bytes: Uint8Array, from: number): { nextOffset: number; nal: Uint8Array } | null {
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
      if ((nalTypeH265 >= 16 && nalTypeH265 <= 21) || nalTypeH265 === 32 || nalTypeH265 === 33 || nalTypeH265 === 34) {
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

function detectUdpFrameType(data: UdpFramePayload): UdpActualFrameType {
  const bytes = framePayloadToUint8Array(data)

  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return 'jpeg'
  }

  return analyzeAnnexBFrame(bytes)?.codec ?? 'unknown'
}

function warnDroppedCompressedUdpFrame(frameType: UdpActualFrameType): void {
  const now = performance.now()
  if (now - lastCompressedFrameDropLogAt < 1000) {
    return
  }

  lastCompressedFrameDropLogAt = now
  console.warn(`[UDP] 前端压缩视频解码已移除，丢弃 ${frameType.toUpperCase()} 帧；请使用后端 MJPEG 输出。`)
}

function toFiniteNumber(value: unknown, fallback = 0): number {
  const numberValue = Number(value)
  return Number.isFinite(numberValue) ? numberValue : fallback
}

function pickPositiveNumber(value: unknown, fallback = 0): number {
  const numberValue = toFiniteNumber(value, 0)
  return numberValue > 0 ? numberValue : fallback
}

function resetUdpStatsForNewStream(timestamp = Date.now()): void {
  udpStats.value = {
    receivedFrames: 0,
    fps: 0,
    bitrate: 0,
    lastFrameTime: timestamp,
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

function resolveUdpDecoderBackend(nextBackend: unknown, previousBackend: string | undefined, hasOutput: boolean): string {
  const backend = typeof nextBackend === 'string' ? nextBackend.trim() : ''
  if (backend && backend !== 'unknown') {
    return backend
  }
  if (previousBackend && previousBackend !== 'unknown') {
    return previousBackend
  }
  return hasOutput ? 'backend-mjpeg' : 'unknown'
}

function applyUdpStatsPayload(payload: UdpStatsEventPayload | null | undefined): void {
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
  const lastFrameTime = pickPositiveNumber(backendStats.lastFrameTime, previous.lastFrameTime)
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
    decoderWaitingKeyframe: Boolean(backendStats.decoderWaitingKeyframe ?? previous.decoderWaitingKeyframe ?? false),
    decoderBackend: resolveUdpDecoderBackend(backendStats.decoderBackend, previous.decoderBackend, hasOutput),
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
      nextStats.fps = Math.max(0, Math.round((receivedFrames - lastUdpStatsSampleFrames) / elapsedSeconds))
      nextStats.bitrate = Math.max(0, Math.round(((totalBytes - lastUdpStatsSampleBytes) * 8) / elapsedSeconds))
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

async function pollUdpBackendStatus(): Promise<void> {
  if (udpStreamStatus.value !== 'connected' || !window.api?.udpStream?.getStatus) {
    return
  }

  try {
    const status = await window.api.udpStream.getStatus()
    if (status?.stats) {
      applyUdpStatsPayload({ stats: status.stats })
    }
  } catch (error) {
    console.warn('[UDP] 查询后端统计失败:', error)
  }
}

function startUdpStatsPoller(): void {
  if (udpStatsPollTimer) {
    clearInterval(udpStatsPollTimer)
  }
  udpStatsPollTimer = window.setInterval(() => {
    void pollUdpBackendStatus()
  }, 1000)
  void pollUdpBackendStatus()
}

function stopUdpStatsPoller(): void {
  if (udpStatsPollTimer) {
    clearInterval(udpStatsPollTimer)
    udpStatsPollTimer = null
  }
}

function formatUdpDecoderBackendLabel(backend: string | undefined): string {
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

const udpDecoderBackendLabel = computed(() => formatUdpDecoderBackendLabel(udpStats.value.decoderBackend))
const udpOutputResolutionLabel = computed(() => {
  const width = udpStats.value.outputWidth ?? 0
  const height = udpStats.value.outputHeight ?? 0
  return width > 0 && height > 0 ? `${width}x${height}` : '等待分辨率'
})

/**
 * 处理接收到的帧数据（直接从 IPC 调用）
 * 架构: UDP → 主进程后端解码/MJPEG → 渲染器 <img>/Image → Canvas
 */
function processReceivedFrame(
  data: UdpFramePayload,
  frameInfo: UdpFrameInfoLike
): Promise<void> | void {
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
    return decodeMjpegFrame(data)
  }

  if (actualFrameType === 'h264' || actualFrameType === 'h265') {
    warnDroppedCompressedUdpFrame(actualFrameType)
    return
  }

  // 未知类型按 MJPEG/JPEG 兜底尝试，避免后端旧协议缺少类型头时黑屏。
  return decodeMjpegFrame(data)
}

/**
 * 启动 UDP 视频流接收
 * 架构: UDP → 后端解码/MJPEG HTTP 流 → <img> / Canvas
 */
async function startUdpStream(): Promise<void> {
  if (!window.api?.udpStream) {
    console.error('[UDP] UDP API 不可用')
    videoStatus.value = 'UDP 功能不可用'
    return
  }

  if (!udpCanvasEl.value || !videoEl.value) {
    console.error('[UDP] Canvas 或 Video 元素未找到')
    videoStatus.value = 'UI 元素未就绪'
    return
  }

  try {
    if (udpCleanupHandler || udpStatsCleanupHandler || udpFpsTimer || udpMediaStream || udpBackendMjpegActive.value) {
      await stopUdpStream()
    }

    if (localStream) {
      localStream.getTracks().forEach((track) => track.stop())
      localStream = null
    }

    latestUdpRenderFrame = null
    udpRenderPumpRunning = false
    udpRenderPumpScheduled = false
    udpBackendMjpegActive.value = false
    udpNativeActive.value = false
    udpMjpegStreamUrl.value = ''
    resetUdpStatsForNewStream()

    udpStreamStatus.value = 'connecting'
    const requestedUdpCodec = udpConfig.value.codec as UdpCodecPreference
    console.log(`[UDP] Requested codec mode: ${requestedUdpCodec}`)
    const effectiveUdpCodec = await resolveUdpCodecPreference(
      requestedUdpCodec
    )
    activeUdpCodec = effectiveUdpCodec as ActiveUdpCodec
    const preference = udpConfig.value.renderer ?? 'auto'
    const capabilities = await getDecodeCapabilities()
    const renderer = preference === 'auto'
      ? (requestedUdpCodec !== 'mjpeg' && capabilities?.nativeVideoAvailable ? 'native' : 'mjpeg')
      : preference
    if (renderer === 'native' && !capabilities?.nativeVideoAvailable) {
      throw new Error('此版本未包含原生硬解，请选择兼容显示')
    }
    if (renderer === 'native' && requestedUdpCodec === 'mjpeg') {
      throw new Error('原生硬解需要 H.265 视频；MJPEG 视频请选择兼容显示')
    }
    udpNativeActive.value = renderer === 'native'
    if (udpNativeActive.value) { await nextTick(); await syncNativeViewport() }
    if (benchmarkMode && renderer === 'native') await startNativeBenchmark()
    videoStatus.value = '正在初始化视频流...'

    // 1. 初始化 Canvas 上下文
    // 根据实际运行的解码器方案选择 Canvas 上下文类型：
    //   - mjpeg: 后端输出本机 MJPEG HTTP 流，前端不再逐帧处理大 payload。
    //   - 其他旧协议 JPEG IPC: 懒创建 2D Canvas 兜底显示。
    if (effectiveUdpCodec === 'mjpeg') {
      udpCanvasCtx = null
      console.log('[UDP] Backend MJPEG stream renderer selected')
    } else {
      udpCanvasCtx = udpCanvasEl.value.getContext('2d', {
        alpha: false,
        desynchronized: true // 降低延迟
      })
      if (!udpCanvasCtx) {
        throw new Error('无法创建 Canvas 2D 上下文')
      }
    }

    // 2. MJPEG fallback 由 <img> 直接消费后端流，不再逐帧创建 Image/Blob。
    pendingUdpImage = null

    videoStatus.value = '正在启动 UDP 接收...'

    // 3. 启动 UDP 服务器
    if (!window.api.udpStream.onFrame) {
      throw new Error('UDP frame listener is unavailable')
    }

    udpCleanupHandler = await window.api.udpStream.onFrame(
      (frameData: { data: UdpFramePayload; info: UdpFrameInfoLike }) => {
        udpStats.value.receivedFrames++
        udpStats.value.lastFrameTime = Date.now()
        udpFrameCountForFps++
        udpBytesReceived += frameData.data.byteLength

        if (shouldRenderViaLatestFrameQueue(frameData)) {
          enqueueUdpRenderFrame(frameData)
        } else {
          void processReceivedFrame(frameData.data, frameData.info)
        }
      }
    )

    if (effectiveUdpCodec === 'mjpeg' && window.api.udpStream.onStats) {
      udpStatsCleanupHandler = window.api.udpStream.onStats((payload: any) => {
        applyUdpStatsPayload(payload)
      })
    }

    const result = await window.api.udpStream.start({
      host: udpConfig.value.host,
      sourceHost: udpConfig.value.sourceHost,
      port: udpConfig.value.port,
      bufferSize: udpConfig.value.bufferSize,
      codec: effectiveUdpCodec,
      requestedCodec: requestedUdpCodec,
      codecDecisionReason: renderer === 'native' ? 'H.265 decoded and presented on D3D11 GPU surfaces' : lastUdpCodecDecisionReason,
      renderer
    })

    const udpStartSuccess = typeof result === 'boolean' ? result : Boolean(result?.success)
    const udpStartError =
      result && typeof result === 'object' && 'error' in result ? result.error : undefined

    if (udpStartSuccess) {
      udpStreamStatus.value = 'connected'
      const codecLabel = formatUdpCodecModeLabel(requestedUdpCodec, effectiveUdpCodec)
      const mjpegStreamUrl =
        result && typeof result === 'object' && 'mjpegStreamUrl' in result
          ? String((result as any).mjpegStreamUrl || '')
          : ''
      if (renderer === 'mjpeg') {
        if (!mjpegStreamUrl) {
          throw new Error('Backend MJPEG stream URL missing')
        }
        udpMjpegStreamUrl.value = `${mjpegStreamUrl}${mjpegStreamUrl.includes('?') ? '&' : '?'}t=${Date.now()}`
        udpBackendMjpegActive.value = true
        udpDirectCanvasActive.value = false
        if (benchmarkMode) startMjpegBenchmark()
      }
      cameraStatus.value = `UDP [${renderer === 'native' ? '原生硬解' : '兼容显示'}] (${udpConfig.value.port})`
      videoStatus.value = '等待首帧...'
      wasConnected.value = true
      if (effectiveUdpCodec === 'mjpeg') {
        startUdpStatsPoller()
      }
      console.log(
        `[UDP] Negotiated codec mode: requested=${requestedUdpCodec}, effective=${effectiveUdpCodec}, renderer=${renderer}`
      )

      // 启动 FPS 计算定时器
      if (effectiveUdpCodec !== 'mjpeg') {
        udpFpsTimer = window.setInterval(() => {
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
      await stopUdpStream()
      udpStreamStatus.value = 'error'
      videoStatus.value = `UDP 启动失败: ${udpStartError || '未知错误'}`
      console.error('[UDP] 启动失败:', udpStartError || result)
    }
  } catch (error) {
    await stopUdpStream()
    udpStreamStatus.value = 'error'
    videoStatus.value = `UDP 错误: ${error instanceof Error ? error.message : '未知错误'}`
    console.error('[UDP] 启动异常:', error)
  }
}

/**
 * 停止 UDP 视频流接收
 */
async function stopUdpStream(): Promise<void> {
  cancelAnimationFrame(benchmarkAnimation)
  benchmarkNativeCleanup?.()
  benchmarkNativeCleanup = null
  udpNativeActive.value = false
  stopUdpStatsPoller()

  if (udpFpsTimer) {
    clearInterval(udpFpsTimer)
    udpFpsTimer = null
  }

  if (window.api?.udpStream) {
    try {
      await window.api.udpStream.stop()
    } catch (error) {
      console.error('[UDP] 停止失败:', error)
    }
  }

  if (udpCleanupHandler) {
    udpCleanupHandler()
    udpCleanupHandler = null
  }

  if (udpStatsCleanupHandler) {
    udpStatsCleanupHandler()
    udpStatsCleanupHandler = null
  }

  // 释放 MediaStream 资源
  if (udpMediaStream) {
    udpMediaStream.getTracks().forEach((track) => track.stop())
    udpMediaStream = null
  }

  // 清理 Canvas 上下文和 Image 对象
  udpCanvasCtx = null
  pendingUdpImage = null
  latestUdpRenderFrame = null
  udpRenderPumpRunning = false
  udpRenderPumpScheduled = false

  // 清除 video 的 srcObject
  if (videoEl.value) {
    videoEl.value.srcObject = null
  }

  udpStreamStatus.value = 'disconnected'
  activeUdpCodec = null
  udpDirectCanvasActive.value = false
  udpBackendMjpegActive.value = false
  udpMjpegStreamUrl.value = ''
  cameraStatus.value = '未连接'
  console.log('[UDP] 视频流接收已停止')
}

/**
 * 连接 MQTT 服务器（通过统一会话控制器执行规则/位置校验、旧连接退出栅栏与会话授权）
 */
async function connectMqtt(options: { auto?: boolean; reason?: string } = {}): Promise<void> {
  if (!window.api?.mqtt) {
    console.error('[MQTT] API 不可用')
    return
  }

  const brokerUrl = useLocalBroker.value
    ? `mqtt://127.0.0.1:${localBrokerPort.value}`
    : mqttConfig.value.brokerUrl

  const clientId = getMqttClientIdForConnection() ?? ''
  const ruleTopics = [...activeRule.value.defaultMqttConfig.topics]
  mqttConfig.value = {
    ...mqttConfig.value,
    clientId,
    topics: ruleTopics
  }

  await mqttSessionController.connect(
    {
      brokerUrl,
      port: mqttConfig.value.port || 3333,
      username: mqttConfig.value.username || undefined,
      password: mqttConfig.value.password || undefined
    },
    options
  )
}

/**
 * 断开 MQTT 连接
 */
async function disconnectMqtt(): Promise<void> {
  if (!window.api?.mqtt) {
    return
  }
  await mqttSessionController.disconnect('manual-disconnect')
}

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

function formatUdpCodecModeLabel(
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

async function getDecodeCapabilities(): Promise<DecodeCapabilities | null> {
  if (!decodeCapabilitiesPromise) {
    decodeCapabilitiesPromise = (async () => {
      try {
        const api = window.api?.udpStream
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

async function resolveUdpCodecPreference(requestedCodec: UdpCodecPreference): Promise<UdpCodecPreference> {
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
  const img = event.target as HTMLImageElement | null
  if (img?.naturalWidth && img?.naturalHeight) {
    updateUdpOutputDimensions(img.naturalWidth, img.naturalHeight)
  }
  videoStatus.value = ''
}

async function renderMjpegFrameAsync(frameData: UdpFramePayload): Promise<void> {
  if (!udpCanvasEl.value || !videoEl.value) return

  const blob = new Blob([frameData], { type: 'image/jpeg' })

  if ('createImageBitmap' in window) {
    try {
      const bitmap = await createImageBitmap(blob)
      try {
        drawMjpegSource(bitmap, bitmap.width, bitmap.height)
      } finally {
        bitmap.close()
      }
      return
    } catch (error) {
      console.warn('[MJPEG] createImageBitmap failed, falling back to Image:', error)
    }
  }

  if (!pendingUdpImage) return

  const img = pendingUdpImage
  const url = URL.createObjectURL(blob)

  await new Promise<void>((resolve) => {
    img.onload = () => {
      drawMjpegSource(img, img.width, img.height)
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

async function decodeMjpegFrame(frameData: UdpFramePayload): Promise<void> {
  await renderMjpegFrameAsync(frameData)

  /*

  img.onload = () => {
    if (canvas.width !== img.width || canvas.height !== img.height) {
      canvas.width = img.width
      canvas.height = img.height
      videoSize.value = { width: img.width, height: img.height }

      if (!udpMediaStream) {
        udpMediaStream = canvas.captureStream(0)
        video.srcObject = udpMediaStream
        video.src = ''
        video.poster = ''
        video.play().catch((e) => console.warn('[UDP] video.play() 失败:', e))
        videoStatus.value = ''
        console.log('[MJPEG] MediaStream 已创建，尺寸:', img.width, 'x', img.height)
      }
    }

    ctx.drawImage(img, 0, 0)

    const track = udpMediaStream?.getVideoTracks()[0] as MediaStreamTrack & {
      requestFrame?: () => void
    }
    if (track?.requestFrame) {
      track.requestFrame()
    }

    URL.revokeObjectURL(url)
  }

  img.onerror = () => {
    URL.revokeObjectURL(url)
    console.warn('[MJPEG] 无效的帧数据')
  }

  img.src = url
  */
}

// ==================== 结束 UDP 图传相关 ====================

/**
 * 启动视频文件播放
 */
async function startVideoFile(): Promise<void> {
  if (!videoEl.value) {
    throw new Error('Video 元素未找到')
  }

  // 清理旧的视频流
  if (localStream) {
    localStream.getTracks().forEach((t) => t.stop())
    localStream = null
  }

  console.log('[Dashboard] 加载视频文件:', videoFilePath.value)
  videoStatus.value = '加载视频文件...'

  try {
    // 通过 IPC 安全读取文件
    const arrayBuffer = await window.api.readVideoFile(videoFilePath.value)
    const blob = new Blob([arrayBuffer], { type: 'video/mp4' })
    const blobUrl = URL.createObjectURL(blob)

    console.log(
      '[Dashboard] Blob URL 已创建，大小:',
      (arrayBuffer.byteLength / 1024 / 1024).toFixed(2),
      'MB'
    )

    const video = videoEl.value
    video.srcObject = null
    video.src = blobUrl
    video.loop = true

    await video.play()

    videoStatus.value = ''
    cameraStatus.value = '视频文件播放中'
    wasConnected.value = true

    console.log('[Dashboard] 视频文件播放成功')
  } catch (error) {
    console.error('[Dashboard] 加载视频失败:', error)
    videoStatus.value = `加载失败: ${error instanceof Error ? error.message : '未知错误'}`
    cameraStatus.value = '错误'
    throw error
  }
}

/**
 * 连接视频源（摄像头、文件或UDP）
 */
async function connect(): Promise<void> {
  if (isConnecting.value) {
    console.log('[Dashboard] 连接中，跳过重复请求')
    return
  }

  isConnecting.value = true

  // 使用微任务让 UI 立即响应
  queueMicrotask(async () => {
    try {
      if (videoSource.value === 'file') {
        await startVideoFile()
        return
      }

      if (videoSource.value === 'udp') {
        await startUdpStream()
        return
      }

      // 摄像头模式：直连 MediaStream
      await connectCamera()
    } catch (error) {
      console.error('[Dashboard] 连接失败:', error)
      videoStatus.value = `错误: ${error instanceof Error ? error.message : '未知错误'}`
      cameraStatus.value = '错误'
      cleanup()
    } finally {
      isConnecting.value = false
    }
  })

  // 子组件 video-connected 事件回调：更新父级状态
}

// Helper that wraps connect and closes settings modal
function handleConnectAndClose(): void {
  connect()
  isSettingsVisible.value = false
}

/**
 * 连接摄像头（直连模式）
 * 直接将 MediaStream 播放到 video 元素，无 WebRTC 本地回环开销
 */
async function connectCamera(): Promise<void> {
  cleanup()
  videoStatus.value = '请授权摄像头访问...'

  // 等待下一帧渲染，确保 UI 更新
  await new Promise((resolve) => requestAnimationFrame(resolve))

  console.log('[Dashboard] 请求摄像头权限...')
  localStream = await getMediaStream()
  console.log('[Dashboard] 摄像头流获取成功, tracks:', localStream.getTracks().length)

  // 直接将摄像头流播放到 video 元素（不使用 WebRTC 本地回环）
  if (videoEl.value) {
    videoEl.value.srcObject = localStream
    videoStatus.value = ''
    cameraStatus.value = '摄像头 (直连)'
    wasConnected.value = true
    console.log('[Dashboard] 摄像头直连成功')


  }
}

// ==================== 键盘事件 ====================
/**
 * 处理全局快捷键
 */
function handleKeyDown(event: KeyboardEvent): void {
  // 如果正在输入或模态框打开，忽略快捷键
  if (
    props.interactionBlocked ||
    renameModal.visible ||
    event.target instanceof HTMLInputElement ||
    event.target instanceof HTMLTextAreaElement
  ) {
    return
  }

  handleGlobalHotkey(event)
}

/**
 * 处理弹丸购买
 */
function runGlobalHotkeyAction(action: GlobalHotkeyAction, event?: KeyboardEvent): void {
  switch (action) {
    case 'toggleSettings':
      isSettingsVisible.value = !isSettingsVisible.value
      break
    case 'exitHudEdit':
      if (isHudInteractive.value) {
        isHudInteractive.value = false
      } else {
        return
      }
      break
    case 'crosshairSettings':
      isCrosshairSettingsVisible.value = !isCrosshairSettingsVisible.value
      break
    case 'ammoPurchase':
      isAmmoPurchaseVisible.value = !isAmmoPurchaseVisible.value
      break
    case 'remoteAmmoPurchase':
      isRemoteAmmoPurchaseVisible.value = !isRemoteAmmoPurchaseVisible.value
      break
    case 'zoomIn':
      handleZoomIn()
      break
    case 'zoomOut':
      handleZoomOut()
      break
    case 'zoomReset':
      if (videoZoom.value > MIN_ZOOM) {
        resetZoom()
      } else {
        return
      }
      break
  }
  event?.preventDefault()
}

function handleGlobalHotkey(event: KeyboardEvent): void {
  const code = event.code
  const keyCode = event.keyCode

  if (code === 'ShowAllWindows' || keyCode === 182) {
    window.api?.isDevToolsOpened?.().then((devToolsOpened) => {
      if (devToolsOpened) {
        window.api?.closeDevTools?.()
      } else {
        window.api?.openDevTools?.()
      }
    })
    event.preventDefault()
    return
  }

  const action = (Object.entries(globalHotkeys.value) as Array<[GlobalHotkeyAction, string]>).find(
    ([, hotkeyCode]) => hotkeyCode === code
  )?.[0]

  if (action) {
    runGlobalHotkeyAction(action, event)
  }
}

function startHotkeyRecording(action: GlobalHotkeyAction): void {
  recordingHotkeyAction.value = action
}

function handleHotkeyRecorderKeydown(event: KeyboardEvent): void {
  if (!recordingHotkeyAction.value) return
  event.preventDefault()
  event.stopPropagation()

  if (event.code === 'Escape') {
    recordingHotkeyAction.value = null
    return
  }

  const action = recordingHotkeyAction.value
  const robotKeyLabel = ROBOT_CONTROL_KEY_LABELS[event.code]

  if (robotKeyLabel) {
    const confirmed = window.confirm(
      `当前按键 ${formatHotkey(event.code)} 是机器人控制按键。\n\n` +
        '设置为全局热键后，在操控模式下按下它会同时触发机器人控制和全局功能。\n\n' +
        '确定仍要使用这个按键吗？'
    )

    if (!confirmed) {
      return
    }
  }

  const previousCode = globalHotkeys.value[action]
  const nextHotkeys = { ...globalHotkeys.value }
  for (const key of Object.keys(nextHotkeys) as GlobalHotkeyAction[]) {
    if (key !== action && nextHotkeys[key] === event.code) {
      nextHotkeys[key] = previousCode
    }
  }
  nextHotkeys[action] = event.code
  globalHotkeys.value = normalizeGlobalHotkeys(nextHotkeys)
  recordingHotkeyAction.value = null
}

function resetGlobalHotkeys(): void {
  globalHotkeys.value = { ...DEFAULT_GLOBAL_HOTKEYS }
  recordingHotkeyAction.value = null
}

function handleAmmoPurchase(amount: number): void {
  // 从可兑换弹量中扣除
  const actualAmount = Math.min(amount, exchangeableAmmo.value)
  exchangeableAmmo.value -= actualAmount
  // 增加到当前弹量
  remainingAmmo.value += actualAmount
  console.log(`[Dashboard] 购买弹丸: ${actualAmount} 发，剩余可兑换: ${exchangeableAmmo.value}`)
}

/**
 * 处理远程弹丸购买
 */
function handleRemoteAmmoPurchase(amount: number): void {
  // TODO: 发送远程弹丸购买请求到服务器
  console.log(`[Dashboard] 远程购买弹丸请求: ${amount} 发`)
}

// ==================== 视频缩放功能 ====================
/**
 * 放大视频
 */
function handleZoomIn(): void {
  if (videoZoom.value < MAX_ZOOM) {
    videoZoom.value = normalizeVideoZoom(videoZoom.value + ZOOM_STEP)
    console.log(`[Dashboard] 视频放大: ${videoZoomText.value}`)
  }
}

/**
 * 缩小视频（不允许低于原始大小）
 */
function handleZoomOut(): void {
  if (videoZoom.value > MIN_ZOOM) {
    videoZoom.value = normalizeVideoZoom(videoZoom.value - ZOOM_STEP)
    console.log(`[Dashboard] 视频缩小: ${videoZoomText.value}`)
  }
}

/**
 * 重置缩放为原始大小
 */
function resetZoom(): void {
  videoZoom.value = MIN_ZOOM
  console.log('[Dashboard] 视频缩放已重置')
}

/**
 * 是否处于放大状态
 */
const isZoomed = computed(() => videoZoom.value > MIN_ZOOM)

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

watch(
  globalHotkeys,
  (value) => {
    saveGlobalHotkeys(value)
  },
  { deep: true, immediate: true }
)

/** 采集层只提交通用输入；规则层负责协议映射。 */
function handleRoboControlFrame(frame: OperatorInput): void {
  controlOutput.sender.send(frame)
}

function handleCaptureChange(captured: boolean): void {
  isMouseCaptured.value = captured
  if (!captured) controlOutput.sender.send(neutralOperatorInput(), { force: true })
  console.log('[Dashboard] 鼠标捕获状态:', captured ? '已捕获' : '已释放')
}

/**
 * 处理机器人特殊操作 (K 键)
 */
function handleRobotAction(action: string, params?: Record<string, unknown>): void {
  console.log('[Dashboard] 机器人操作:', action, params)

  switch (action) {
    case 'hero-deploy':
      // 英雄部署模式切换
      // TODO: 发送部署命令
      break
    case 'engineer-assembly-menu':
      // 工程装配菜单
      // TODO: 处理装配菜单逻辑
      break
    case 'engineer-start-assembly':
      // 工程开始装配
      // TODO: 发送装配命令
      break
    case 'engineer-cancel-assembly':
      // 工程取消装配
      // TODO: 发送取消命令
      break
    case 'infantry-power-rune':
      // 步兵激活能量机关
      // TODO: 发送激活命令
      break
    case 'drone-air-support':
      // 无人机空中支援
      // TODO: 发送空中支援命令
      break
    case 'drone-dart-fire':
      // 无人机发射飞镖
      // TODO: 发送飞镖命令
      break
    default:
      console.warn('[Dashboard] 未知机器人操作:', action)
  }
}

// ==================== Dashboard 界面配置管理 ====================

/**
 * 获取当前 Dashboard 界面配置
 * 优先从 panelRegistry 获取实时位置，若无则使用模板默认值
 */
function getCurrentDashboardConfig(): DashboardLayoutConfig {
  const panelsConfig: DashboardLayoutConfig['panels'] = []

  // 遍历所有 HUD 面板模板
  Object.entries(hudTemplatesStore.templates).forEach(([id, template]) => {
    // 获取当前可见性状态
    const isVisible = panelVisibility[template.title] !== false

    // 尝试从 panelRegistry 获取实时位置
    const panelInfo = panelRegistry.get(template.title)
    let currentPosition = {
      top: template.position.top,
      left: template.position.left,
      right: template.position.right,
      bottom: template.position.bottom
    }
    let currentSize = {
      width: template.size.width,
      height: template.size.height
    }

    if (panelInfo) {
      // 使用面板的实际位置
      const actualPosition = panelInfo.getPosition()
      currentPosition = {
        top: actualPosition.top,
        left: actualPosition.left,
        right: actualPosition.right,
        bottom: actualPosition.bottom
      }
      currentSize = {
        width: actualPosition.width,
        height: actualPosition.height
      }
    }

    panelsConfig.push({
      id,
      title: template.title,
      visible: isVisible,
      position: currentPosition,
      size: currentSize,
      options: {
        hideTitleBar: template.options.hideTitleBar,
        transparent: template.options.transparent,
        opacity: template.options.opacity
      }
    })
  })

  return {
    name: '',
    version: '1.0',
    createdAt: new Date().toISOString(),
    modifiedAt: new Date().toISOString(),
    panels: panelsConfig
  }
}

/**
 * 处理 Dashboard 配置加载
 * 同时更新模板数据和实际面板位置
 */
function handleDashboardConfigLoaded(config: DashboardLayoutConfig): void {
  console.log('[Dashboard] 加载界面配置:', config.name)

  // 应用面板配置
  for (const panelConfig of config.panels) {
    // 更新可见性
    panelVisibility[panelConfig.title] = panelConfig.visible

    // 查找对应的模板
    const template = hudTemplatesStore.templates[panelConfig.id]
    if (template) {
      // 更新模板数据（用于新创建的面板）
      template.position = panelConfig.position
      template.size = panelConfig.size
      template.options.hideTitleBar = panelConfig.options.hideTitleBar
      template.options.transparent = panelConfig.options.transparent
      template.options.opacity = panelConfig.options.opacity
    }

    // 同时更新已渲染的面板实际位置
    const panelInfo = panelRegistry.get(panelConfig.title)
    if (panelInfo) {
      panelInfo.setPosition({
        top: panelConfig.position.top,
        left: panelConfig.position.left,
        right: panelConfig.position.right,
        bottom: panelConfig.position.bottom,
        width: panelConfig.size.width,
        height: panelConfig.size.height
      })
    }
  }

  console.log('[Dashboard] 配置应用完成，已更新', config.panels.length, '个面板')
}

/**
 * 处理 Dashboard 配置变更
 */
function handleDashboardConfigChanged(filename: string): void {
  console.log('[Dashboard] 配置已切换:', filename || '默认配置')
}

/**
 * 重新加载应用
 */
function handleReload(): void {
  // if (window.api?.reload) {
  //   console.log('[Dashboard] 重新加载应用...')
  //   window.api.reload()
  // }
  console.log('[Dashboard] 重新加载功能暂未实现')
}

// ==================== 生命周期 ====================
// ==================== 下拉框选项 ====================
// cameraOptions 已迁移到 VideoSourceManager 组件，父组件无需单独维护。

const robotOptions = computed<Array<{ value: string; label: string }>>(() => {
  return robotTypes.value.map((robot) => ({
    label: robot,
    value: robot
  }))
})

// ==================== 生命周期钩子 ====================
// UDP 错误监听清理函数
watch(
  () => telemetry.currentRobotType,
  (robotName) => {
    if (robotName && selectedRobot.value !== robotName) {
      selectedRobot.value = robotName
      console.log('[Dashboard] Robot selection synced from MQTT server:', robotName)
    }
  }
)

let udpErrorCleanup: (() => void) | null = null
let mqttStatusCleanup: (() => void) | null = null
let mqttBrokerStatusCleanup: (() => void) | null = null

onMounted(async () => {
  console.log('[Dashboard] 组件已挂载')

  // 加载 HUD 模板并初始化组件配置
  await hudTemplatesStore.loadTemplates()

  // 等待 DOM 更新后加载各个面板的组件配置
  await nextTick()
  nativeResizeObserver = new ResizeObserver(scheduleNativeViewport)
  if (videoAreaEl.value) nativeResizeObserver.observe(videoAreaEl.value)
  window.addEventListener('resize', scheduleNativeViewport)
  loadPanelWidgets()

  try {

    // 检查 UDP 流状态
    if (window.api?.udpStream) {
      const udpStatus = await window.api.udpStream.getStatus()
      if (udpStatus.running) {
        udpStreamStatus.value = 'connected'
        console.log('[Dashboard] UDP 流服务运行中')
      }
    }
  } catch (error) {
    console.warn('[Dashboard] 获取服务器状态失败:', error)
  }

  // 监听 UDP 错误
  if (window.api?.udpStream?.onError) {
    udpErrorCleanup = window.api.udpStream.onError((error: string) => {
      console.error('[UDP] 错误:', error)
      udpStreamStatus.value = 'error'
      videoStatus.value = `UDP 错误: ${error}`
    })
  }

  // 监听 MQTT 状态变化（统一交给会话控制器校验，防止旧会话迟到状态恢复联机）
  if (window.api?.mqtt?.onStatus) {
    mqttStatusCleanup = window.api.mqtt.onStatus(
      (data: { status: string; connected: boolean; reconnectAttempt?: number; clientId: string | null; revision: number }) => {
        console.log('[MQTT] 状态变化:', data.status)
        mqttSessionController.reconcileStatus(data)
      }
    )
  }

  // 获取 MQTT 初始状态
  if (window.api?.mqtt?.getStatus) {
    try {
      const status = await window.api.mqtt.getStatus()
      mqttSessionController.reconcileStatus(status)
    } catch (error) {
      console.warn('[Dashboard] 获取 MQTT 状态失败:', error)
    }
  }

  if (window.api?.mqtt?.onLocalBrokerStatus) {
    mqttBrokerStatusCleanup = window.api.mqtt.onLocalBrokerStatus(
      (data: { status: string; port: number }) => {
        console.log('[Local Broker] 状态变化:', data)
        localBrokerStatus.value = data.status as 'stopped' | 'starting' | 'running' | 'error'
        localBrokerPort.value = data.port
      }
    )
  }

  // 获取本地 Broker 初始状态
  if (window.api?.mqtt?.getLocalBrokerStatus) {
    try {
      const brokerState = await window.api.mqtt.getLocalBrokerStatus()
      localBrokerStatus.value = brokerState.status as 'stopped' | 'starting' | 'running' | 'error'
      localBrokerPort.value = brokerState.port
    } catch (error) {
      console.warn('[Dashboard] 获取本地 Broker 状态失败:', error)
    }
  }

  // 注册全局快捷键
  window.addEventListener('keydown', handleKeyDown)

  // 加载摄像头设备列表
  await loadCameraDevices()

  // 加载机器人配置文件
  try {
    if (window.api?.getRobotConfig) {
      robotConfig.value = await window.api.getRobotConfig()
      console.log('[Dashboard] 机器人配置加载成功:', robotConfig.value)
    }
  } catch (error) {
    console.warn('[Dashboard] 无法加载机器人配置:', error)
  }

  // 加载机器人类型列表
  try {
    if (window.api?.getRobotTypes) {
      robotTypes.value = await window.api.getRobotTypes()
      if (robotTypes.value.length > 0) {
        selectedRobot.value = robotTypes.value[0]
        console.log('[Dashboard] 默认选择机器人:', selectedRobot.value)
        // 配置加载由 RobotStateManager 组件通过 watch robotName prop 自动处理
      }
    }
  } catch (error) {
    console.warn('[Dashboard] 无法加载机器人类型:', error)
  }

  const benchmark = await window.api.udpStream.getBenchmarkConfig()
  benchmarkMode = Boolean(benchmark)
  if (benchmark) {
    videoSource.value = 'udp'
    udpConfig.value = { ...udpConfig.value, host: '127.0.0.1', sourceHost: '127.0.0.1', port: benchmark.port, codec: 'h265', renderer: benchmark.renderer }
    await startUdpStream()
  }
  if (!benchmark && window.api?.mqtt && !mqttAutoConnectAttempted && mqttStatus.value !== 'connected') {
    mqttAutoConnectAttempted = true
    void connectMqtt({ auto: true })
  }

  // 加载 HUD 模板
  await hudTemplatesStore.loadTemplates()
})

onUnmounted(() => {
  nativeResizeObserver?.disconnect()
  cancelAnimationFrame(nativeViewportAnimation)
  cancelAnimationFrame(benchmarkAnimation)
  window.removeEventListener('resize', scheduleNativeViewport)
  document.documentElement.classList.remove('native-video-active')
  window.removeEventListener('blur', releaseControl)
  stopControlConnectionWatch()
  stopSessionConnectionSub()
  stopSessionInvalidateSub()
  stopSessionReleaseControlSub()
  controlOutput.sender.dispose()
  console.log('[Dashboard] 组件卸载中...')

  // 清理 UDP 错误监听
  if (udpErrorCleanup) {
    udpErrorCleanup()
    udpErrorCleanup = null
  }

  // 清理 MQTT 监听
  if (mqttStatusCleanup) {
    mqttStatusCleanup()
    mqttStatusCleanup = null
  }
  if (mqttBrokerStatusCleanup) {
    mqttBrokerStatusCleanup()
    mqttBrokerStatusCleanup = null
  }

  // 移除事件监听
  window.removeEventListener('keydown', handleKeyDown)

  // 清理资源
  cleanup()
})

onActivated(() => {
  console.log('[Dashboard] 组件激活')

  // 重新添加键盘事件监听（确保先移除再添加，避免重复）
  window.removeEventListener('keydown', handleKeyDown)
  window.addEventListener('keydown', handleKeyDown)

  // 自动重连（如果之前已连接）
  if (wasConnected.value) {
    console.log('[Dashboard] 自动重连视频源...')
    connect()
  }

  // 性能优化：不自动启动模拟，由用户或视频连接触发
})

onMounted(() => window.addEventListener('blur', releaseControl))

onDeactivated(() => {
  console.log('[Dashboard] 组件失活')

  // 移除键盘事件监听，避免在其他页面触发（如 3D 地图页面）
  window.removeEventListener('keydown', handleKeyDown)

  // 清理资源（保留 wasConnected 状态）
  cleanup()
})

// ==================== HUD 上下文菜单逻辑 ====================
const contextMenu = ref({
  visible: false,
  x: 0,
  y: 0,
  type: 'create',
  target: ''
})

const handleHudContextMenu = (event: MouseEvent): void => {
  if (!isHudInteractive.value) return

  // 阻止默认菜单
  event.preventDefault()

  // 显示自定义菜单
  contextMenu.value = {
    visible: true,
    x: event.clientX,
    y: event.clientY,
    type: 'create',
    target: ''
  }
}

const handlePanelContextMenu = (payload: { event: MouseEvent; title: string }): void => {
  if (!isHudInteractive.value) return

  const { event, title } = payload

  // 显示自定义菜单 (编辑)
  contextMenu.value = {
    visible: true,
    x: event.clientX,
    y: event.clientY,
    type: 'panel',
    target: title
  }
}

const closeContextMenu = (): void => {
  contextMenu.value.visible = false
}

// ==================== HUD 状态管理 ====================
const hudTemplatesStore = useHudTemplatesStore()

// 组件映射表
const componentMap = {
  VehicleAttitude,
  ModuleStatus,
  RobotStateManager,
  PanelWidgetContainer,
  MiniMap,
  ViewportFrame,
  MessageList,
  PitchIndicator,
  WeaponStatus,
  VideoZoomStatus
} as Record<string, Component>

const panelVisibility = reactive<Record<string, boolean>>({})

// 监听模板加载，自动更新 panelVisibility
hudTemplatesStore.$subscribe((_mutation, state) => {
  Object.values(state.templates).forEach((template) => {
    if (panelVisibility[template.title] === undefined) {
      // 使用 defaultVisible 配置，如果未定义则默认显示
      panelVisibility[template.title] = template.options.defaultVisible !== false
    }
  })
})

// ==================== 菜单动作处理 ====================

// 重命名模态框状态
const renameModal = reactive({
  visible: false,
  targetId: '',
  currentTitle: '',
  newTitle: ''
})

const handleRenamePanel = (title: string): void => {
  // Find template by title
  const entry = Object.entries(hudTemplatesStore.templates).find(([_, t]) => t.title === title)
  if (!entry) {
    console.error('Template not found for title:', title)
    return
  }
  const [id] = entry

  renameModal.targetId = id
  renameModal.currentTitle = title
  renameModal.newTitle = title
  renameModal.visible = true
}

const confirmRename = async (): Promise<void> => {
  if (renameModal.newTitle && renameModal.newTitle !== renameModal.currentTitle) {
    if (typeof hudTemplatesStore.renameTemplate !== 'function') {
      console.error('renameTemplate method is missing on store!', hudTemplatesStore)
      alert('功能未就绪，请刷新页面重试')
      return
    }
    await hudTemplatesStore.renameTemplate(renameModal.targetId, renameModal.newTitle)

    // Update panelVisibility key to prevent ghost entries
    const oldTitle = renameModal.currentTitle
    const newTitle = renameModal.newTitle
    if (panelVisibility[oldTitle] !== undefined) {
      const isVisible = panelVisibility[oldTitle]
      delete panelVisibility[oldTitle]
      panelVisibility[newTitle] = isVisible
    }
  }
  renameModal.visible = false
}

const handleCreateWidget = (payload: { panelName: string; styleId: string } | string): void => {
  // 兼容旧版接口（只有styleId）和新版接口（包含panelName和styleId）
  if (typeof payload === 'string') {
    console.log('创建新组件 (旧版):', payload)
    return
  }

  console.log('创建组件:', payload)

  const containerRef = panelContainerRefs[payload.panelName]
  if (!containerRef) {
    console.error(`未找到面板 "${payload.panelName}" 的容器`)
    console.log('可用的面板:', Object.keys(panelContainerRefs))
    return
  }

  containerRef.addWidget(payload.styleId)
  console.log(`已在 "${payload.panelName}" 中添加组件 "${payload.styleId}"`)
}

const handleEditPanel = (target: string): void => {
  console.log('编辑组件:', target)
  // TODO: 打开属性编辑面板
}

const handleDeletePanel = async (target: string): Promise<void> => {
  console.log('删除组件:', target)

  // 1. 检查是否为系统内置面板（vehicle-attitude, module-status, robot-status）
  const entry = Object.entries(hudTemplatesStore.templates).find(([_, t]) => t.title === target)
  if (entry) {
    const [id] = entry
    const isBuiltInPanel = ['vehicle-attitude', 'module-status', 'robot-status'].includes(id)

    if (isBuiltInPanel) {
      alert('系统内置窗口无法删除，只能隐藏')
      return
    }

    // 2. 检查该窗口是否被其他配置使用
    if (window.api?.dashboardConfig) {
      const usageResult = await window.api.dashboardConfig.checkPanelUsage(id)
      if (usageResult.success && usageResult.usedBy.length > 0) {
        // 获取当前配置文件名
        const currentConfig = dashboardConfigRef.value?.currentConfigFilename || ''
        // 过滤掉当前配置，检查是否有其他配置使用该窗口
        const otherConfigsUsingPanel = usageResult.usedBy.filter(
          (c: { filename: string; name: string }) => c.filename !== currentConfig
        )

        if (otherConfigsUsingPanel.length > 0) {
          const configNames = otherConfigsUsingPanel.map((c: { name: string }) => c.name).join('、')
          alert(
            `无法删除窗口 "${target}"，该窗口正被以下配置使用：\n${configNames}\n\n如需删除，请先从这些配置中移除该窗口。`
          )
          return
        }
      }
    }

    // 3. 确认对话框（仅用于自定义面板）
    if (!confirm(`确定要删除窗口 "${target}" 吗？此操作不可恢复。`)) {
      return
    }

    // Call store to delete file
    if (typeof hudTemplatesStore.deleteTemplate === 'function') {
      await hudTemplatesStore.deleteTemplate(id)
    }
    // Remove from visibility map
    if (panelVisibility[target] !== undefined) {
      delete panelVisibility[target]
    }
  } else {
    // Not found in templates, just hide
    if (panelVisibility[target] !== undefined) {
      panelVisibility[target] = false
    }
  }
}

const handleToggleDrawingMode = (): void => {
  store.setDrawingMode(!isDrawingMode.value)
  console.log('切换绘图模式:', !isDrawingMode.value)
}

// DrawingLayer 的 ref
const drawingLayerRef = ref<InstanceType<typeof DrawingLayer> | null>(null)

// 窗口内组件容器的 ref存储（使用reactive以便动态添加key）
const panelContainerRefs = reactive<
  Record<string, InstanceType<typeof PanelWidgetContainer> | null>
>({})

const handleTogglePanel = (target: string): void => {
  console.log('切换组件可见性:', target)
  if (panelVisibility[target] !== undefined) {
    panelVisibility[target] = !panelVisibility[target]
  }
}

const handleAddCustomPanel = async (): Promise<void> => {
  console.log('新建自定义窗口')
  if (typeof hudTemplatesStore.createCustomTemplate !== 'function') {
    console.error('createCustomTemplate method is missing on store!', hudTemplatesStore)
    alert('功能未就绪，请刷新页面重试')
    return
  }
  await hudTemplatesStore.createCustomTemplate()
  Object.values(hudTemplatesStore.templates).forEach((template) => {
    if (panelVisibility[template.title] === undefined) {
      panelVisibility[template.title] = template.options.defaultVisible !== false
    }
  })
}

const handleManageComponents = (target: string): void => {
  console.log('管理组件排布:', target)
  // TODO: 进入组件编辑模式
}

// 加载面板组件配置
const loadPanelWidgets = (): void => {
  Object.entries(hudTemplatesStore.templates).forEach(([_id, template]) => {
    if (template.widgets && template.widgets.length > 0) {
      const containerRef = panelContainerRefs[template.title]
      if (containerRef) {
        containerRef.setWidgets(template.widgets)
        console.log(`[Dashboard] 加载面板 "${template.title}" 的组件配置:`, template.widgets.length)
      }
    }
  })
}

// 处理组件更新事件（自动保存）
const handleWidgetsUpdated = async (panelTitle: string): Promise<void> => {
  const containerRef = panelContainerRefs[panelTitle]
  if (containerRef) {
    const widgets = containerRef.getWidgets()
    // 查找对应的模板 ID
    const template = Object.entries(hudTemplatesStore.templates).find(
      ([_, t]) => t.title === panelTitle
    )
    if (template) {
      await hudTemplatesStore.saveWidgetsToTemplate(template[0], widgets)
      console.log(`[Dashboard] 自动保存面板 "${panelTitle}" 的组件配置`)
    }
  }
}

// 保存面板组件配置
const savePanelWidgets = async (): Promise<void> => {
  for (const [title, containerRef] of Object.entries(panelContainerRefs)) {
    if (containerRef) {
      const widgets = containerRef.getWidgets()
      // 查找对应的模板 ID
      const template = Object.entries(hudTemplatesStore.templates).find(
        ([_, t]) => t.title === title
      )
      if (template && widgets.length > 0) {
        await hudTemplatesStore.saveWidgetsToTemplate(template[0], widgets)
        console.log(`[Dashboard] 保存面板 "${title}" 的组件配置:`, widgets.length)
      }
    }
  }
}

// 监听编辑模式变化，退出时自动保存
watch(isHudInteractive, async (newValue, oldValue) => {
  if (oldValue === true && newValue === false) {
    // 从编辑模式退出，保存所有面板的组件配置
    console.log('[Dashboard] 退出编辑模式，保存组件配置...')
    await savePanelWidgets()
  }
})

const handleCreateGraphic = (payload: unknown): void => {
  console.log('创建图形:', payload)
  // TODO: 创建全局图形
}

const handlePlaceGraphicTemplate = (payload: {
  category: string
  template: { filename: string; content: string }
}): void => {
  console.log('放置组件模板:', payload)

  if (!drawingLayerRef.value) {
    console.error('绘图层未初始化')
    return
  }

  // 如果未处于绘图模式，先切换到绘图模式
  if (!isDrawingMode.value) {
    store.setDrawingMode(true)
    // 等待下一帧再加载模板，确保 DrawingLayer 已渲染
    nextTick(() => {
      if (drawingLayerRef.value?.loadTemplateFromXML) {
        drawingLayerRef.value.loadTemplateFromXML(payload.template.content)
        console.log(`已加载模板: ${payload.template.filename}`)
      }
    })
  } else {
    // 已在绘图模式，直接加载
    if (drawingLayerRef.value.loadTemplateFromXML) {
      drawingLayerRef.value.loadTemplateFromXML(payload.template.content)
      console.log(`已加载模板: ${payload.template.filename}`)
    }
  }
}

// Register after all child/menu refs have been initialized.
watch(isAnyMenuOpen, open => { if (open) releaseControl() }, { flush: 'sync' })
</script>

<template>
  <div class="dashboard-root" :class="{ 'native-video': udpNativeActive }">
    <main ref="videoAreaEl" class="video-stream-area">
      <video
        v-show="!udpDirectCanvasActive && !udpBackendMjpegActive && !udpNativeActive"
        ref="videoEl"
        class="video-stream"
        :style="{ transform: `scale(${videoZoom})` }"
        autoplay
        playsinline
        muted
      ></video>

      <img
        ref="udpMjpegImageEl"
        v-show="udpBackendMjpegActive"
        class="video-stream udp-mjpeg-stream"
        crossorigin="anonymous"
        :src="udpMjpegStreamUrl"
        :style="{ transform: `scale(${videoZoom})` }"
        decoding="async"
        alt=""
        @load="handleMjpegStreamLoad"
      />

      <!-- UDP 图传帧渲染 Canvas（直接显示，绕过 captureStream + <video>） -->
      <canvas
        ref="udpCanvasEl"
        :class="udpDirectCanvasActive && !udpBackendMjpegActive ? 'video-stream' : 'udp-canvas-hidden'"
        :style="udpDirectCanvasActive && !udpBackendMjpegActive ? { transform: `scale(${videoZoom})` } : undefined"
        :aria-hidden="!udpDirectCanvasActive || udpBackendMjpegActive"
      ></canvas>

      <!-- 缩放指示器 -->
      <Transition name="fade">
        <div v-if="isZoomed" class="zoom-indicator">
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <circle cx="11" cy="11" r="8"></circle>
            <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
            <line x1="11" y1="8" x2="11" y2="14"></line>
            <line x1="8" y1="11" x2="14" y2="11"></line>
          </svg>
          <span class="zoom-value">{{ videoZoomText }}</span>
          <span class="zoom-hint">
            按 <kbd>{{ formatHotkey(globalHotkeys.zoomReset) }}</kbd> 恢复
          </span>
        </div>
      </Transition>

      <!-- 低血量屏幕红色渐晕效果 -->
      <Transition name="fade">
        <div
          v-if="lowHealthVignetteOpacity > 0"
          class="low-health-vignette"
          :class="{ critical: isLowHealthCritical }"
          :style="{
            '--vignette-opacity': lowHealthVignetteOpacity
          }"
          aria-label="低血量警告"
        ></div>
      </Transition>


      <!-- 全局绘图层 -->
      <DrawingLayer
        ref="drawingLayerRef"
        :visible="isDrawingMode"
        :video-size="videoSize"
        @close="store.setDrawingMode(false)"
      />

      <div v-if="!wasConnected" class="cockpit-standby">
        <span class="standby-reticle">+</span>
        <h1>等待图传接入</h1>
        <p>{{ isConnecting ? videoStatus : '在连接配置中选择视频来源。' }}</p>
        <button :disabled="isConnecting" @click="openSettings('network')">{{ isConnecting ? '正在连接…' : '配置图传与连接' }}</button>
      </div>
      <div v-else-if="videoStatus" class="video-status-overlay">
        {{ videoStatus }}
        <small v-if="videoSource === 'udp' && udpStreamStatus === 'connected'" class="udp-wait-stats">
          已接收 {{ ((udpStats.totalBytes ?? 0) / 1024 / 1024).toFixed(2) }} MB ·
          已输出 {{ udpStats.receivedFrames }} 帧 ·
          已丢弃 {{ udpStats.droppedFrames ?? 0 }} ·
          错误 {{ udpStats.errors ?? 0 }} ·
          {{ udpStats.decoderWaitingKeyframe ? '等待关键帧' : '未等待关键帧' }} ·
          解码器 {{ udpStats.decoderBackend ?? 'unknown' }} ·
          待解码 {{ udpStats.decodeQueueDepth ?? 0 }}
        </small>
      </div>

      <!-- 动态准星（带环形热量进度） -->
      <div
        v-if="wasConnected || props.workbenchMode || isHudInteractive"
        class="crosshair"
        :style="{
          '--crosshair-color': crosshairConfig.color,
          '--crosshair-outline': crosshairConfig.outlineColor,
          '--crosshair-size': crosshairConfig.size + 'px',
          '--crosshair-thickness': crosshairConfig.thickness + 'px',
          '--crosshair-gap': crosshairConfig.gap + 'px',
          '--crosshair-outline-thickness': crosshairConfig.outlineThickness + 'px',
          '--crosshair-opacity': crosshairConfig.opacity,
          '--center-dot-size': crosshairConfig.centerDotSize + 'px'
        }"
        :data-style="crosshairConfig.style"
      >
        <!-- 热量环 -->
        <svg class="crosshair-ring" viewBox="0 0 80 80" width="80" height="80" aria-hidden="true">
          <circle
            class="ring-bg"
            cx="40"
            cy="40"
            r="36"
            fill="none"
            stroke="rgba(255,255,255,0.06)"
            stroke-width="4"
          />
          <circle
            class="ring"
            cx="40"
            cy="40"
            r="36"
            fill="none"
            :stroke="ringColor"
            stroke-width="4"
            stroke-linecap="round"
            :style="{
              strokeDasharray: ringCircumference,
              strokeDashoffset: ringCircumference * (1 - heatPercent)
            }"
          />
        </svg>

        <!-- 准星图形 -->
        <div class="crosshair-shape">
          <template v-if="crosshairConfig.style === 'cross'">
            <div class="line line-top"></div>
            <div class="line line-bottom"></div>
            <div class="line line-left"></div>
            <div class="line line-right"></div>
          </template>
          <template v-else-if="crosshairConfig.style === 't-shape'">
            <div class="line line-top"></div>
            <div class="line line-left"></div>
            <div class="line line-right"></div>
          </template>
          <template v-else-if="crosshairConfig.style === 'circle'">
            <div class="shape-circle"></div>
          </template>
          <template v-else-if="crosshairConfig.style === 'square'">
            <div class="shape-square"></div>
          </template>
          <template v-else-if="crosshairConfig.style === 'dot'">
            <div class="center-dot" style="--center-dot-size: 6px"></div>
          </template>
          <div
            v-if="crosshairConfig.centerDot && crosshairConfig.style !== 'dot'"
            class="center-dot"
          ></div>
        </div>
      </div>

      <div v-if="props.workbenchMode || isHudInteractive" class="hint">
        按 <kbd>{{ formatHotkey(globalHotkeys.toggleSettings) }}</kbd> 打开设置 | 按
        <kbd>{{ formatHotkey(globalHotkeys.crosshairSettings) }}</kbd> 准星设置 | 按
        <kbd>{{ formatHotkey(globalHotkeys.ammoPurchase) }}</kbd> 弹丸购买 | 按
        <kbd>{{ formatHotkey(globalHotkeys.remoteAmmoPurchase) }}</kbd> 远程补弹
      </div>
    </main>

    <!-- HUD 层：默认不可交互（控制模式），在设置菜单中开启编辑模式 -->
    <div
      class="hud-layer"
      :class="{ interactive: isHudInteractive }"
      v-show="!isDrawingMode && !props.focusMode && (props.workbenchMode || isHudInteractive || props.customHudMode)"
      @contextmenu="handleHudContextMenu"
    >
      <!-- HUD 编辑模式指示器 -->
      <Transition name="fade">
        <div v-if="isHudInteractive" class="hud-edit-indicator">
          <div class="hud-edit-badge">
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <rect x="3" y="3" width="7" height="7"></rect>
              <rect x="14" y="3" width="7" height="7"></rect>
              <rect x="14" y="14" width="7" height="7"></rect>
              <rect x="3" y="14" width="7" height="7"></rect>
            </svg>
            <span>HUD 编辑模式</span>
            <span class="hint">按 <kbd>ESC</kbd> 退出</span>
          </div>
        </div>
      </Transition>

      <!-- 动态加载的自定义面板 -->
      <template v-for="(template, id) in hudTemplatesStore.templates" :key="id">
        <HudPanel
          v-if="panelVisibility[template.title]"
          :title="template.title"
          :team="selectedTeam || 'red'"
          :initial-style="{
            bottom: template.position.bottom,
            left: template.position.left,
            right: template.position.right,
            top: template.position.top,
            width: template.size.width,
            height: template.size.height
          }"
          :resizable="template.options.resizable"
          :hide-title-bar="template.options.hideTitleBar"
          :transparent="template.options.transparent"
          @panel-context-menu="handlePanelContextMenu"
        >
          <!-- 判断是否为默认面板，默认面板使用原组件，自定义面板使用 PanelWidgetContainer -->
          <template v-if="template.content?.component && componentMap[template.content.component]">
            <!-- 默认面板：使用原组件渲染 -->
            <!-- VehicleAttitude 特殊处理 -->
            <VehicleAttitude
              v-if="template.content.component === 'VehicleAttitude'"
              :chassis-yaw="chassisYaw"
              :gimbal-yaw="gimbalYaw"
              :team="selectedTeam || 'red'"
              v-bind="template.content.props"
            />
            <!-- PitchIndicator 特殊处理 - 绑定云台俯仰角 -->
            <PitchIndicator
              v-else-if="template.content.component === 'PitchIndicator'"
              :pitch="gimbalPitch"
              v-bind="template.content.props"
            />
            <!-- WeaponStatus 特殊处理 - 枪口热量和弹药显示 -->
            <WeaponStatus
              v-else-if="template.content.component === 'WeaponStatus'"
              v-bind="template.content.props"
            />
            <VideoZoomStatus
              v-else-if="template.content.component === 'VideoZoomStatus'"
              :zoom="videoZoom"
              :min-zoom="MIN_ZOOM"
              :max-zoom="MAX_ZOOM"
              :step="ZOOM_STEP"
              @update:zoom="videoZoom = normalizeVideoZoom($event)"
              v-bind="template.content.props"
            />
            <!-- RobotStateManager 特殊处理 -->
            <RobotStateManager
              v-else-if="template.content.component === 'RobotStateManager'"
              ref="robotStateRef"
              :robot-name="selectedRobot"
              :team="selectedTeam || 'red'"
              v-bind="template.content.props"
              @config-loaded="handleRobotConfigLoaded"
            />
            <!-- ModuleStatus 和其他通用组件 -->
            <component
              v-else
              :is="componentMap[template.content.component]"
              v-bind="template.content.props"
              :team="selectedTeam || 'red'"
            />
          </template>
          <template v-else>
            <!-- 自定义面板：使用 PanelWidgetContainer 管理窗口内组件 -->
            <PanelWidgetContainer
              :ref="
                (el) => {
                  if (el && typeof el !== 'string') {
                    panelContainerRefs[template.title] = el as InstanceType<
                      typeof PanelWidgetContainer
                    >
                  }
                }
              "
              :panel-id="id"
              :editable="isHudInteractive"
              @widgets-updated="handleWidgetsUpdated(template.title)"
            />
          </template>
        </HudPanel>
      </template>

      <!-- HUD 上下文菜单 -->
      <HudContextMenu
        :visible="contextMenu.visible"
        :x="contextMenu.x"
        :y="contextMenu.y"
        :type="contextMenu.type"
        :target="contextMenu.target"
        :panels="panelVisibility"
        @close="closeContextMenu"
        @create-widget="handleCreateWidget"
        @edit-panel="handleEditPanel"
        @toggle-panel="handleTogglePanel"
        @delete-panel="handleDeletePanel"
        @add-custom-panel="handleAddCustomPanel"
        @manage-components="handleManageComponents"
        @create-graphic="handleCreateGraphic"
        @rename-panel="handleRenamePanel"
        @toggle-drawing-mode="handleToggleDrawingMode"
        @place-graphic-template="handlePlaceGraphicTemplate"
      />

      <!-- 消息通知窗口 -->
      <MessageWindow />
    </div>
    <!-- 结束 hud-layer -->

    <!-- 重命名模态框 -->
    <Transition name="modal-fade">
      <div v-if="renameModal.visible" class="modal-backdrop" @click="renameModal.visible = false">
        <div class="modal-content rename-modal" @click.stop>
          <div class="settings-header">
            <h3>重命名窗口</h3>
          </div>
          <div class="rename-body">
            <input
              v-model="renameModal.newTitle"
              type="text"
              class="rename-input"
              placeholder="输入新名称"
              @keyup.enter="confirmRename"
              @keydown.esc="renameModal.visible = false"
            />
            <div class="rename-actions">
              <button class="btn-secondary" @click="renameModal.visible = false">取消</button>
              <button class="btn-primary" @click="confirmRename">确定</button>
            </div>
          </div>
        </div>
      </div>
    </Transition>

    <Transition name="modal-fade">
      <div v-if="isSettingsVisible" class="modal-backdrop" @click="isSettingsVisible = false">
        <div class="modal-content settings-modal" @click.stop>
          <button class="modal-close-btn" title="Close" @click="isSettingsVisible = false">
            ×
          </button>

          <div class="settings-header">
            <h3>图传设置</h3>
            <p class="settings-subtitle">配置视频源、网络参数和机器人类型</p>
          </div>

          <!-- 标签页导航 -->
          <div class="tabs-nav">
            <button
              class="tab-item"
              :class="{ active: activeTab === 'video' }"
              @click="activeTab = 'video'"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <rect x="2" y="7" width="20" height="14" rx="2" ry="2"></rect>
                <path d="M16 3l-4 4-4-4"></path>
              </svg>
              <span>视频源</span>
            </button>
            <button
              class="tab-item"
              :class="{ active: activeTab === 'network' }"
              @click="activeTab = 'network'"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <circle cx="12" cy="12" r="10"></circle>
                <line x1="2" y1="12" x2="22" y2="12"></line>
                <path
                  d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"
                ></path>
              </svg>
              <span>网络</span>
            </button>
            <button
              class="tab-item"
              :class="{ active: activeTab === 'robot' }"
              @click="activeTab = 'robot'"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
                <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
              </svg>
              <span>机器人</span>
            </button>
            <button
              class="tab-item"
              :class="{ active: activeTab === 'display' }"
              @click="activeTab = 'display'"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <circle cx="12" cy="12" r="3"></circle>
                <path
                  d="M12 1v6m0 6v6M5.64 5.64l4.24 4.24m4.24 4.24l4.24 4.24M1 12h6m6 0h6M5.64 18.36l4.24-4.24m4.24-4.24l4.24-4.24"
                ></path>
              </svg>
              <span>显示</span>
            </button>
            <button
              class="tab-item"
              :class="{ active: activeTab === 'hotkeys' }"
              @click="activeTab = 'hotkeys'"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <rect x="3" y="5" width="18" height="14" rx="2"></rect>
                <path d="M7 9h.01M11 9h.01M15 9h.01M19 9h.01M7 13h10"></path>
              </svg>
              <span>键位</span>
            </button>
          </div>

          <!-- 标签页内容 -->
          <div ref="tabsContentEl" class="tabs-content">
            <!-- 视频源标签页 -->
            <div v-show="activeTab === 'video'" class="tab-panel">
              <VideoSourceManager
                v-model:video-source="videoSource"
                v-model:selected-camera-id="selectedCameraId"
                v-model:video-file-path="videoFilePath"
                v-model:udp-config="udpConfig"
                :connected="wasConnected"
                @video-connected="handleVideoConnected"
              />

              <!-- 界面配置管理 -->
              <div class="config-divider"></div>
              <DashboardConfigManager
                ref="dashboardConfigRef"
                :get-current-config="getCurrentDashboardConfig"
                @config-loaded="handleDashboardConfigLoaded"
                @config-changed="handleDashboardConfigChanged"
              />
            </div>

            <!-- 网络标签页 -->
            <div v-show="activeTab === 'network'" class="tab-panel">
              <div class="panel-section">
                <h4 class="section-title">
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <circle cx="12" cy="12" r="10"></circle>
                    <line x1="2" y1="12" x2="22" y2="12"></line>
                    <path
                      d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"
                    ></path>
                  </svg>
                  机器人连接
                </h4>
                <div class="form-item">
                  <label for="ip">IP 地址</label>
                  <input id="ip" v-model="ipAddress" type="text" placeholder="127.0.0.1" />
                </div>
                <div class="hint-text">
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <circle cx="12" cy="12" r="10"></circle>
                    <line x1="12" y1="16" x2="12" y2="12"></line>
                    <line x1="12" y1="8" x2="12.01" y2="8"></line>
                  </svg>
                  默认 127.0.0.1 表示本机，用于连接这台电脑上的官方选手端。此处也用于筛选视频来源。
                </div>
              </div>

              <!-- UDP 图传设置 -->
              <div class="panel-section">
                <h4 class="section-title">
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <path d="M5 12.55a11 11 0 0 1 14.08 0"></path>
                    <path d="M1.42 9a16 16 0 0 1 21.16 0"></path>
                    <path d="M8.53 16.11a6 6 0 0 1 6.95 0"></path>
                    <circle cx="12" cy="20" r="1"></circle>
                  </svg>
                  UDP 图传设置
                </h4>
                <div class="form-item">
                  <label for="udp-port">监听端口</label>
                  <input
                    id="udp-port"
                    v-model.number="udpConfig.port"
                    type="number"
                    min="1024"
                    max="65535"
                    placeholder="3334"
                  />
                </div>

                <!-- 编码类型和缓冲区大小 - 放在一排 -->
                <div class="form-row-group">
                  <div class="form-item flex-1">
                    <label for="udp-codec">编码类型</label>
                    <select id="udp-codec" v-model="udpConfig.codec" class="codec-select">
                      <option
                        v-for="opt in codecOptions"
                        :key="opt.value"
                        :value="opt.value"
                        :disabled="opt.disabled"
                      >
                        {{ opt.label }}
                      </option>
                    </select>
                  </div>
                  <div class="form-item flex-1">
                    <label for="udp-buffer">缓冲区大小</label>
                    <select
                      id="udp-buffer"
                      v-model.number="udpConfig.bufferSize"
                      class="buffer-select"
                    >
                      <option :value="65536">64 KB</option>
                      <option :value="131072">128 KB</option>
                      <option :value="262144">256 KB</option>
                      <option :value="524288">512 KB</option>
                      <option :value="1048576">1 MB</option>
                      <option :value="2097152">2 MB</option>
                      <option :value="4194304">4 MB</option>
                      <option :value="8388608">8 MB</option>
                    </select>
                  </div>
                </div>

                <div class="form-item">
                  <label for="udp-renderer">画面显示方式</label>
                  <select id="udp-renderer" v-model="udpConfig.renderer" class="codec-select">
                    <option value="auto">自动选择</option>
                    <option value="native">原生硬解（Windows）</option>
                    <option value="mjpeg">兼容显示（旧版）</option>
                  </select>
                  <p class="codec-hint">原生硬解直接显示 H.265 视频；不支持时可切换兼容显示。更改后重新连接生效。</p>
                </div>
                <div class="codec-hint">
                  <template v-if="udpConfig.codec === 'auto'"> 自动检测帧格式（推荐） </template>
                  <template v-else-if="udpConfig.codec === 'mjpeg'">
                    接收 MJPEG 格式的视频
                  </template>
                  <template v-else-if="udpConfig.codec === 'h264'">
                    当前不支持 H.264 视频
                  </template>
                  <template v-else-if="udpConfig.codec === 'h265'">
                    接收并显示官方图传使用的 H.265 视频
                  </template>
                </div>

                <!-- UDP 连接状态 -->
                <div class="udp-status-section">
                  <div class="status-row-inline">
                    <span class="status-label">连接状态:</span>
                    <span
                      class="status-badge udp-status"
                      :class="{
                        connected: udpStreamStatus === 'connected',
                        connecting: udpStreamStatus === 'connecting',
                        disconnected: udpStreamStatus === 'disconnected',
                        error: udpStreamStatus === 'error'
                      }"
                    >
                      {{
                        udpStreamStatus === 'connected'
                          ? '已连接'
                          : udpStreamStatus === 'connecting'
                            ? '连接中...'
                            : udpStreamStatus === 'error'
                              ? '连接错误'
                              : '未连接'
                      }}
                    </span>
                  </div>
                  <template v-if="udpStreamStatus === 'connected'">
                    <div class="udp-stats">
                      <div class="stat-item">
                        <span class="stat-label">帧率:</span>
                        <span class="stat-value">{{ udpStats.fps }} FPS</span>
                      </div>
                      <div class="stat-item">
                        <span class="stat-label">码率:</span>
                        <span class="stat-value"
                          >{{ (udpStats.bitrate / 1024 / 1024).toFixed(2) }} Mbps</span
                        >
                      </div>
                      <div class="stat-item">
                        <span class="stat-label">已接收:</span>
                        <span class="stat-value">{{ udpStats.receivedFrames }} 帧</span>
                      </div>
                      <div class="stat-item">
                        <span class="stat-label">解码:</span>
                        <span class="stat-value">{{ udpDecoderBackendLabel }}</span>
                      </div>
                      <div class="stat-item">
                        <span class="stat-label">输出:</span>
                        <span class="stat-value">{{ udpOutputResolutionLabel }}</span>
                      </div>
                    </div>
                  </template>
                </div>

                <div class="hint-text">
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <circle cx="12" cy="12" r="10"></circle>
                    <line x1="12" y1="16" x2="12" y2="12"></line>
                    <line x1="12" y1="8" x2="12.01" y2="8"></line>
                  </svg>
                  默认在本机 3334 端口接收视频；视频发送端也要使用这个目标端口。
                </div>
              </div>

              <!-- MQTT 设置区域 -->
              <div class="panel-section">
                <h4 class="section-title">
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <path d="M4 11a9 9 0 0 1 9 9"></path>
                    <path d="M4 4a16 16 0 0 1 16 16"></path>
                    <circle cx="5" cy="19" r="1"></circle>
                  </svg>
                  状态数据连接（MQTT）
                </h4>

                <div class="form-item">
                  <label for="mqtt-broker">服务器地址</label>
                  <div class="input-with-button">
                    <input
                      id="mqtt-broker"
                      v-model="mqttConfig.brokerUrl"
                      type="text"
                      placeholder="mqtt://127.0.0.1:3333"
                    />
                    <button
                      v-if="mqttStatus === 'disconnected' || mqttStatus === 'error'"
                      class="inline-action-btn"
                      :disabled="mqttTeardownInProgress"
                      @click="() => connectMqtt()"
                    >
                      {{ mqttTeardownInProgress ? '断开旧连接中...' : '连接' }}
                    </button>
                    <button
                      v-else
                      class="inline-action-btn disconnect"
                      :disabled="mqttTeardownInProgress"
                      @click="disconnectMqtt"
                    >
                      断开
                    </button>
                  </div>
                  <span class="input-hint"
                    >本机默认填 mqtt://127.0.0.1:3333；连接其他电脑时替换其中的 IP。</span
                  >
                  <span v-if="mqttRuleSwitchNotice" class="input-hint warning">
                    {{ mqttRuleSwitchNotice }}
                  </span>
                  <span v-else-if="mqttNeedsManualReconnect" class="input-hint warning">
                    IP、端口、规则或操控位置已修改，请手动重新连接 MQTT
                  </span>
                </div>

                <div class="form-item">
                  <label for="mqtt-port">MQTT 端口</label>
                  <input
                    id="mqtt-port"
                    v-model.number="mqttConfig.port"
                    type="number"
                    min="1024"
                    max="65535"
                    placeholder="3333"
                  />
                </div>

                <div class="form-grid-2col">
                  <div class="form-item">
                    <label for="mqtt-clientid">机器人编号（Client ID · 由操控位置自动填写）</label>
                    <div class="input-with-button">
                      <input
                        id="mqtt-clientid"
                        v-model.trim="mqttConfig.clientId"
                        type="text"
                        inputmode="numeric"
                        readonly
                        placeholder="请在「机器人」页选择操控位置"
                      />
                      <button
                        type="button"
                        class="inline-action-btn"
                        @click="activeTab = 'robot'"
                      >
                        选位置
                      </button>
                    </div>
                    <span class="input-hint">
                      当前规则：{{ activeRule.label }} · 操控位置：{{
                        activeOperatorPosition
                          ? `${activeOperatorPosition.displayLabel} (ID ${activeOperatorPosition.clientId})`
                          : '未选择（请点击“选位置”选择）'
                      }}
                      · 当前连接：{{ mqttActiveClientId ?? '未连接' }}
                    </span>
                    <span
                      v-if="!activeOperatorPosition"
                      class="input-hint warning"
                    >当前规则尚未设置有效操控位置，请先在「机器人」页选择阵营与岗位</span>
                    <span
                      v-else-if="mqttStatus === 'connected' && mqttConfig.clientId.trim() !== mqttActiveClientId"
                      class="input-hint warning"
                    >操控位置已更改，请手动重新连接生效</span>
                  </div>
                  <div class="form-item">
                    <label for="mqtt-username">用户名 (可选)</label>
                    <input
                      id="mqtt-username"
                      v-model="mqttConfig.username"
                      type="text"
                      placeholder="无需认证留空"
                    />
                  </div>
                </div>

                <!-- MQTT 连接状态 -->
                <div class="mqtt-status-section">
                  <div class="status-row-inline">
                    <span class="status-label">连接状态:</span>
                    <span
                      class="status-badge mqtt-status"
                      :class="{
                        connected: mqttStatus === 'connected',
                        connecting: mqttStatus === 'connecting' || mqttStatus === 'reconnecting',
                        disconnected: mqttStatus === 'disconnected',
                        error: mqttStatus === 'error'
                      }"
                    >
                      {{
                        mqttStatus === 'connected'
                          ? '已连接'
                          : mqttStatus === 'connecting'
                            ? '连接中...'
                            : mqttStatus === 'reconnecting'
                              ? '自动重连中...'
                              : mqttStatus === 'error'
                                ? '连接错误'
                                : '未连接'
                      }}
                    </span>
                  </div>
                  <template v-if="mqttStatus === 'connected'">
                    <div class="mqtt-stats">
                      <div class="stat-item">
                        <span class="stat-label">已发送:</span>
                        <span class="stat-value">{{ mqttStats.messagesSent }} 条</span>
                      </div>
                      <div class="stat-item">
                        <span class="stat-label">已接收:</span>
                        <span class="stat-value">{{ connectionStore.messagesReceived }} 条</span>
                      </div>
                      <div class="stat-item" v-if="connectionStore.lastMessageTime > 0">
                        <span class="stat-label">最后消息:</span>
                        <span class="stat-value">{{
                          new Date(connectionStore.lastMessageTime).toLocaleTimeString()
                        }}</span>
                      </div>
                    </div>
                  </template>
                </div>

                <div class="hint-text">
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <circle cx="12" cy="12" r="10"></circle>
                    <line x1="12" y1="16" x2="12" y2="12"></line>
                    <line x1="12" y1="8" x2="12.01" y2="8"></line>
                  </svg>
                  接收血量、热量和比赛状态。点击上方“连接”后，检查已接收消息数是否增加。
                </div>

                <!-- MQTT 指令发送面板（仅调试模式显示） -->
                <MqttCommandPanel
                  v-if="isDebugMode"
                  :connected="mqttStatus === 'connected'"
                />
              </div>
            </div>

            <!-- 机器人标签页 -->
            <div v-show="activeTab === 'robot'" class="tab-panel">
              <!-- 机器人模式与操控位置设置组件 -->
              <RoboModeSettings
                v-model="selectedRobot"
                :robot-options="robotOptions"
                @robot-change="handleRobotChange"
              />

              <div v-if="mqttRuleSwitchNotice" class="hint-text" style="margin-top: 12px; color: #fcd34d">
                <span>{{ mqttRuleSwitchNotice }}</span>
              </div>

              <div class="hint-text" style="margin-top: 12px">
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <circle cx="12" cy="12" r="10"></circle>
                  <line x1="12" y1="16" x2="12" y2="12"></line>
                  <line x1="12" y1="8" x2="12.01" y2="8"></line>
                </svg>
                「操控位置」决定实际连接和操控的机器人 ID；「查看机器人」仅改变界面查看对象，不会改变实际操控对象
              </div>
            </div>

            <!-- 显示标签页 -->
            <div v-show="activeTab === 'hotkeys'" class="tab-panel">
              <div class="panel-section">
                <h4 class="section-title">
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <rect x="3" y="5" width="18" height="14" rx="2"></rect>
                    <path d="M7 9h.01M11 9h.01M15 9h.01M19 9h.01M7 13h10"></path>
                  </svg>
                  全局键位设置
                </h4>
                <div class="hotkey-groups" @keydown.capture="handleHotkeyRecorderKeydown">
                  <div
                    v-for="group in GLOBAL_HOTKEY_GROUPS"
                    :key="group.title"
                    class="hotkey-group"
                  >
                    <div class="hotkey-group-title">{{ group.title }}</div>
                    <button
                      v-for="item in group.actions"
                      :key="item.action"
                      type="button"
                      class="hotkey-row"
                      :class="{ recording: recordingHotkeyAction === item.action }"
                      @click="startHotkeyRecording(item.action)"
                    >
                      <span class="hotkey-meta">
                        <strong>{{ item.label }}</strong>
                        <small>{{ item.description }}</small>
                      </span>
                      <kbd>
                        {{
                          recordingHotkeyAction === item.action
                            ? '按下新键...'
                            : formatHotkey(globalHotkeys[item.action])
                        }}
                      </kbd>
                    </button>
                  </div>
                </div>
                <div class="hotkey-actions">
                  <button class="modal-button-secondary" type="button" @click="resetGlobalHotkeys">
                    恢复默认键位
                  </button>
                </div>
                <div class="hint-text">
                  点击某一行后按下新键即可绑定；按 Esc 取消录入。若新键与已有动作冲突，会自动交换键位。
                </div>
              </div>
            </div>

            <div v-show="activeTab === 'display'" class="tab-panel">
              <div class="panel-section">
                <h4 class="section-title">
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <circle cx="12" cy="12" r="3"></circle>
                    <path
                      d="M12 1v6m0 6v6M5.64 5.64l4.24 4.24m4.24 4.24l4.24 4.24M1 12h6m6 0h6M5.64 18.36l4.24-4.24m4.24-4.24l4.24-4.24"
                    ></path>
                  </svg>
                  准星与界面
                </h4>
                <button class="action-card" @click="isCrosshairSettingsVisible = true">
                  <div class="action-icon">
                    <svg
                      width="24"
                      height="24"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                    >
                      <circle cx="12" cy="12" r="10"></circle>
                      <circle cx="12" cy="12" r="3"></circle>
                      <line x1="12" y1="2" x2="12" y2="5"></line>
                      <line x1="12" y1="19" x2="12" y2="22"></line>
                      <line x1="2" y1="12" x2="5" y2="12"></line>
                      <line x1="19" y1="12" x2="22" y2="12"></line>
                    </svg>
                  </div>
                  <div class="action-content">
                    <div class="action-title">自定义准星</div>
                    <div class="action-desc">调整准星样式、颜色和大小</div>
                  </div>
                  <svg
                    class="action-arrow"
                    width="20"
                    height="20"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <polyline points="9 18 15 12 9 6"></polyline>
                  </svg>
                </button>
                <button class="action-card" @click="handleReload">
                  <div class="action-icon">
                    <svg
                      width="24"
                      height="24"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                    >
                      <polyline points="23 4 23 10 17 10"></polyline>
                      <polyline points="1 20 1 14 7 14"></polyline>
                      <path
                        d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"
                      ></path>
                    </svg>
                  </div>
                  <div class="action-content">
                    <div class="action-title">刷新界面</div>
                    <div class="action-desc">重新加载所有UI组件</div>
                  </div>
                  <svg
                    class="action-arrow"
                    width="20"
                    height="20"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <polyline points="9 18 15 12 9 6"></polyline>
                  </svg>
                </button>
              </div>

            </div>
          </div>

          <!-- 底部操作栏 -->
          <div class="settings-footer">
            <div class="footer-info">
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path>
              </svg>
              <span>按 <kbd>{{ formatHotkey(globalHotkeys.toggleSettings) }}</kbd> 关闭菜单</span>
            </div>
            <div class="footer-actions">
              <!-- HUD 编辑模式切换 -->
              <button
                class="modal-button-secondary hud-edit-btn"
                :class="{ active: isHudInteractive }"
                @click="isHudInteractive = !isHudInteractive"
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <rect x="3" y="3" width="7" height="7"></rect>
                  <rect x="14" y="3" width="7" height="7"></rect>
                  <rect x="14" y="14" width="7" height="7"></rect>
                  <rect x="3" y="14" width="7" height="7"></rect>
                </svg>
                {{ isHudInteractive ? 'HUD 编辑中' : '编辑 HUD' }}
              </button>
              <button class="modal-button-secondary" @click="isSettingsVisible = false">
                关闭
              </button>
              <button class="modal-button-primary" @click="handleConnectAndClose">
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <polyline points="16 3 21 3 21 8"></polyline>
                  <line x1="4" y1="20" x2="21" y2="3"></line>
                  <polyline points="21 16 21 21 16 21"></polyline>
                  <line x1="15" y1="15" x2="21" y2="21"></line>
                  <line x1="4" y1="4" x2="9" y2="9"></line>
                </svg>
                应用并连接
              </button>
            </div>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 准星设置弹窗 -->
    <Transition name="modal-fade">
      <div
        v-if="isCrosshairSettingsVisible"
        class="modal-backdrop"
        @click="isCrosshairSettingsVisible = false"
      >
        <div class="modal-content modal-wide" @click.stop>
          <button class="modal-close-btn" title="Close" @click="isCrosshairSettingsVisible = false">
            ×
          </button>
          <h3>准星配置</h3>
          <CrosshairSettings v-model="crosshairConfig" />
          <div class="modal-actions" style="margin-top: 20px">
            <button class="modal-button-primary" @click="isCrosshairSettingsVisible = false">
              确定
            </button>
          </div>
          <div class="key-hint-footer">
            <span>按 <kbd>{{ formatHotkey(globalHotkeys.crosshairSettings) }}</kbd> 关闭设置</span>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 弹丸购买菜单 -->
    <AmmoPurchaseMenu
      v-if="isAmmoPurchaseVisible"
      :current-ammo="remainingAmmo"
      :exchangeable-ammo="exchangeableAmmo"
      @purchase="handleAmmoPurchase"
      @close="isAmmoPurchaseVisible = false"
    />

    <!-- 远程弹丸购买菜单 -->
    <RemoteAmmoPurchaseMenu
      v-if="isRemoteAmmoPurchaseVisible"
      @purchase="handleRemoteAmmoPurchase"
      @close="isRemoteAmmoPurchaseVisible = false"
    />

    <!-- 机器人操控组件 -->
    <CockpitOverlay v-if="!props.customHudMode && !props.workbenchMode && !isHudInteractive && !isDrawingMode" :focus-mode="props.focusMode" />
    <div v-if="!props.interactionBlocked && !isAnyMenuOpen && !isHudInteractive && !isDrawingMode" class="cockpit-control" :class="{ captured: isMouseCaptured }">
      <button :disabled="!connectionStore.connected || mqttTeardownInProgress || isMouseCaptured" @click="armControl">{{ isMouseCaptured ? '键鼠控制已启用' : '启用键鼠控制' }}</button>
      <span>{{ isMouseCaptured ? 'Esc 菜单 / 按住 Backspace 临时释放' : connectionStore.connected ? '返回视野后需手动启用' : '请先建立 MQTT 连接' }}</span>
    </div>
    <RoboControl
      ref="roboControlRef"
      :input-policy="controlOutput.rule.inputPolicy"
      :enabled="controlArmed && !isAnyMenuOpen && connectionStore.connected && !isDrawingMode"
      :hud-edit-mode="isHudInteractive"
      @control-frame="handleRoboControlFrame"
      @capture-change="handleCaptureChange"
    />

    <!-- K 键机器人特殊操作提示 -->
    <RobotActionHint ref="robotActionHintRef" :enabled="!props.interactionBlocked && connectionStore.connected && !isSettingsVisible && !isCrosshairSettingsVisible && !isHudInteractive && (controlArmed || Boolean(robotActionHintRef?.isAssemblyMenuOpen) || Boolean(robotActionHintRef?.isDartTargeting))" @action="handleRobotAction" />
  </div>
</template>

<style scoped>
.cockpit-standby { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; flex-direction: column; gap: 14px; color: #a3c1cd; background: radial-gradient(ellipse at 50% 45%, #203740, #0b1820 65%); }
.standby-reticle { display: grid; place-items: center; width: 70px; height: 70px; border: 1px solid #91b7c44d; border-radius: 50%; font: 34px var(--font-tech-mono); margin-bottom: 10px; }
.standby-eyebrow { font: 10px var(--font-tech-mono); letter-spacing: .16em; color: #7399ab; }
.cockpit-standby h1 { font-size: 26px; font-weight: 400; letter-spacing: .14em; }
.cockpit-standby p { font-size: 12px; color: #8ba8b5; max-width: 70%; text-align: center; }
.cockpit-standby button, .cockpit-control button { padding: 10px 18px; border: 1px solid #b1dfe580; border-radius: 3px; background: #b1dfe5; color: #142a35; font-size: 12px; cursor: pointer; }
.cockpit-standby button:hover, .cockpit-control button:hover:not(:disabled) { background: #d0f0f4; }
.cockpit-standby small { color: #657f8c; font-size: 10px; margin-top: 8px; }
.cockpit-control { position: absolute; z-index: 70; bottom: 52px; left: 50%; transform: translateX(-50%); display: flex; align-items: center; flex-direction: column; gap: 8px; font-size: 10px; color: #8ea9b5; }
.cockpit-control button:disabled { cursor: default; color: #81959c; background: #0e1c24cc; border-color: #385460; }
.cockpit-control.captured { pointer-events: none; }
.cockpit-control.captured button { color: #b7dabb; }
.cockpit-control button:focus-visible, .cockpit-standby button:focus-visible { outline: 2px solid #d0f0f4; outline-offset: 4px; }
@media (max-width: 700px) { .cockpit-control { bottom: 12px; } .cockpit-control span { display: none; } .cockpit-standby { padding-bottom: 160px; } }

.dashboard-root {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: #000;
  /* GPU 加速和性能优化 */
  transform: translateZ(0);
  contain: layout style paint;
}
.dashboard-root.native-video, .native-video .video-stream-area { background: transparent; }

/* HUD 交互层 */
.hud-layer {
  position: absolute;
  inset: 0;
  z-index: 50;
  pointer-events: none; /* 默认不响应鼠标事件 */
}

.hud-layer.interactive {
  pointer-events: auto; /* 交互模式下响应鼠标事件 */
}

/* HUD 内的面板需要能接收事件 */
.hud-layer.interactive :deep(.hud) {
  pointer-events: auto;
}

/* 非编辑模式下，允许 Buff/判罚图标悬停提示 */
.hud-layer :deep(.buff-icon),
.hud-layer :deep(.penalty-icon) {
  pointer-events: auto;
}

/* 车辆姿态容器样式 */
.vehicle-attitude-container {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 10px;
}

/* HUD 编辑模式指示器 - 与操控模式指示器风格统一 */
.hud-edit-indicator {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 1000;
  pointer-events: none;
}

.hud-edit-badge {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 16px;
  background: rgba(59, 130, 246, 0.9);
  color: white;
  font-size: 13px;
  font-weight: 500;
  border-radius: 20px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
  white-space: nowrap;
  animation: pulse-glow-blue 2s ease-in-out infinite;
}

.hud-edit-badge svg {
  opacity: 0.9;
  flex-shrink: 0;
}

.hud-edit-badge .hint {
  opacity: 0.7;
  font-size: 11px;
  margin-left: 6px;
  padding-left: 10px;
  border-left: 1px solid rgba(255, 255, 255, 0.3);
}

.hud-edit-badge kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  margin: 0 2px;
  background: rgba(255, 255, 255, 0.2);
  border: 1px solid rgba(255, 255, 255, 0.3);
  border-radius: 3px;
  font-family: inherit;
  font-size: 10px;
  font-weight: 600;
}

@keyframes pulse-glow-blue {
  0%,
  100% {
    box-shadow: 0 4px 12px rgba(59, 130, 246, 0.4);
  }
  50% {
    box-shadow: 0 4px 20px rgba(59, 130, 246, 0.7);
  }
}

.video-stream-area {
  position: absolute;
  inset: 0;
  display: flex;
  justify-content: center;
  align-items: center;
  z-index: 1;
  background: #000;
  /* GPU 加速优化 */
  transform: translateZ(0);
  will-change: contents;
  contain: strict;
}

.video-stream {
  width: 100%;
  height: 100%;
  object-fit: contain;
  /* GPU 加速渲染 */
  transform-origin: center center;
  will-change: transform;
  backface-visibility: hidden;
  transition: transform 0.15s ease-out;
}

.udp-mjpeg-stream {
  display: block;
  user-select: none;
  pointer-events: none;
}

/* ==================== 视频缩放指示器 ==================== */
.zoom-indicator {
  position: absolute;
  top: 16px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 16px;
  background: rgba(0, 0, 0, 0.7);
  color: white;
  font-size: 13px;
  font-weight: 500;
  border-radius: 20px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
  z-index: 10;
  pointer-events: none;
  backdrop-filter: blur(10px);
}

.zoom-indicator svg {
  opacity: 0.9;
  color: #60a5fa;
}

.zoom-value {
  font-family: 'Consolas', 'Monaco', monospace;
  color: #60a5fa;
  font-weight: 600;
}

.zoom-hint {
  opacity: 0.7;
  font-size: 11px;
  margin-left: 6px;
  padding-left: 10px;
  border-left: 1px solid rgba(255, 255, 255, 0.3);
}

.zoom-indicator kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  margin: 0 2px;
  background: rgba(255, 255, 255, 0.2);
  border: 1px solid rgba(255, 255, 255, 0.3);
  border-radius: 3px;
  font-family: inherit;
  font-size: 10px;
  font-weight: 600;
}

/* ==================== 低血量屏幕渐晕效果 ==================== */
.low-health-vignette {
  position: absolute;
  inset: 0;
  z-index: 5;
  pointer-events: none;
  /* 径向渐变：从透明中心到红色边缘 */
  background: radial-gradient(
    ellipse at center,
    transparent 20%,
    rgba(139, 0, 0, calc(var(--vignette-opacity) * 0.4)) 50%,
    rgba(139, 0, 0, calc(var(--vignette-opacity) * 0.8)) 80%,
    rgba(139, 0, 0, var(--vignette-opacity)) 100%
  );
  /* 平滑过渡 */
  transition: opacity 0.5s ease-in-out;
  /* GPU 加速 */
  transform: translateZ(0);
  will-change: opacity;
}

/* 低血量临界状态 (< 25%)：添加脉搏动画 */
.low-health-vignette.critical {
  animation: health-pulse 1.5s ease-in-out infinite;
}

@keyframes health-pulse {
  0%,
  100% {
    opacity: 0.9;
  }
  50% {
    opacity: 1;
  }
}

/* 淡入淡出过渡 */
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.5s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

/* UDP Canvas 隐藏样式（用于 captureStream 生成 MediaStream） */
.udp-canvas-hidden {
  position: absolute;
  width: 0;
  height: 0;
  opacity: 0;
  pointer-events: none;
  /* 不影响布局 */
  visibility: hidden;
}

.video-status-overlay {
  position: absolute;
  color: #888;
  font-size: 1.5rem;
  user-select: none;
  background: rgba(0, 0, 0, 0.2);
  padding: 8px 16px;
  border-radius: 8px;
}

.udp-wait-stats {
  display: block;
  margin-top: 8px;
  font-size: 12px;
}

.hint {
  position: absolute;
  bottom: 18px;
  left: 50%;
  transform: translateX(-50%);
  color: rgba(255, 255, 255, 0.28);
  font-size: 12px;
  z-index: 50;
}

.hint kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  margin: 0 2px;
  background: rgba(255, 255, 255, 0.1);
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 3px;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.5);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
}

/* 准星样式 */
.crosshair {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 100px;
  height: 100px;
  z-index: 10;
  pointer-events: none;
}

.crosshair-ring {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: 0;
}

.crosshair .ring {
  transform: rotate(90deg) scaleX(-1);
  transform-origin: 40px 40px;
  transition:
    stroke-dashoffset 0.25s cubic-bezier(0.4, 0, 0.2, 1),
    stroke 0.2s;
}

.crosshair-shape {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}

/* 准星线条 */
.crosshair .line {
  position: absolute;
  background: var(--crosshair-color);
  opacity: var(--crosshair-opacity);
  box-shadow:
    0 0 calc(var(--crosshair-outline-thickness) * 2px) var(--crosshair-outline),
    inset 0 0 calc(var(--crosshair-outline-thickness) * 2px) var(--crosshair-outline);
}

.crosshair .line-top {
  top: calc(50% - var(--crosshair-gap) - var(--crosshair-size));
  left: 50%;
  width: var(--crosshair-thickness);
  height: var(--crosshair-size);
  transform: translateX(-50%);
}

.crosshair .line-bottom {
  top: calc(50% + var(--crosshair-gap));
  left: 50%;
  width: var(--crosshair-thickness);
  height: var(--crosshair-size);
  transform: translateX(-50%);
}

.crosshair .line-left {
  top: 50%;
  left: calc(50% - var(--crosshair-gap) - var(--crosshair-size));
  width: var(--crosshair-size);
  height: var(--crosshair-thickness);
  transform: translateY(-50%);
}

.crosshair .line-right {
  top: 50%;
  left: calc(50% + var(--crosshair-gap));
  width: var(--crosshair-size);
  height: var(--crosshair-thickness);
  transform: translateY(-50%);
}

/* 中心点 */
.crosshair .center-dot {
  position: absolute;
  top: 50%;
  left: 50%;
  width: var(--center-dot-size);
  height: var(--center-dot-size);
  background: var(--crosshair-color);
  border-radius: 50%;
  transform: translate(-50%, -50%);
  opacity: var(--crosshair-opacity);
  box-shadow: 0 0 calc(var(--crosshair-outline-thickness) * 2px) var(--crosshair-outline);
}

/* 圆形和方形样式 */
.crosshair .shape-circle,
.crosshair .shape-square {
  position: absolute;
  top: 50%;
  left: 50%;
  width: calc(var(--crosshair-size) * 2);
  height: calc(var(--crosshair-size) * 2);
  transform: translate(-50%, -50%);
  border: var(--crosshair-thickness) solid var(--crosshair-color);
  opacity: var(--crosshair-opacity);
  box-sizing: border-box;
  box-shadow:
    0 0 calc(var(--crosshair-outline-thickness) * 2px) var(--crosshair-outline),
    inset 0 0 calc(var(--crosshair-outline-thickness) * 2px) var(--crosshair-outline);
}

.crosshair .shape-circle {
  border-radius: 50%;
}

/* HUD 内部内容样式 */
.small-body {
  font-size: 14px;
  font-weight: 600;
  font-family: var(--font-tech-cn);
  letter-spacing: 0.5px;
}
.status-row {
  display: flex;
  justify-content: space-between;
  padding: 6px 0;
  border-bottom: 1px dashed rgba(255, 255, 255, 0.03);
}
.status-row:last-child {
  border-bottom: none;
}

.status-row.status-detail {
  padding: 4px 0;
  font-size: 12px;
  opacity: 0.85;
}

.status-row.status-detail span:first-child {
  color: rgba(255, 255, 255, 0.5);
  font-family: var(--font-tech-mono);
}

.status-row.status-detail .value {
  font-size: 11px;
  opacity: 0.9;
}

.status-divider {
  height: 1px;
  background: rgba(255, 255, 255, 0.1);
  margin: 8px 0;
}

/* 性能统计文本颜色 */
.text-success {
  color: #4ade80;
  font-weight: 600;
}

.text-info {
  color: #60a5fa;
  font-weight: 600;
}

.text-warning {
  color: #fbbf24;
  font-weight: 600;
}

.text-danger {
  color: #f87171;
  font-weight: 600;
}

/* 注意: 本车状态面板样式已移动到 RobotStateManager.vue 组件中 */

/* Settings Grid specific styles */
.settings-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  margin-top: 8px;
}
.settings-column {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* 新设置模态框样式 - 磨砂玻璃效果 */
.settings-modal {
  width: 720px !important;
  max-width: 95vw;
  max-height: 85vh;
  display: flex;
  flex-direction: column;
  /* 磨砂玻璃效果 - 与 StatusBar/HudPanel 统一 */
  background-color: rgba(25, 28, 38, 0.65);
  backdrop-filter: blur(30px) saturate(1.2);
  -webkit-backdrop-filter: blur(30px) saturate(1.2);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 16px;
  box-shadow:
    inset 0 1px 1px rgba(255, 255, 255, 0.05),
    0 25px 50px -12px rgba(0, 0, 0, 0.5);
  /* GPU 加速优化 */
  transform: translateZ(0);
  contain: layout style;
}

.settings-header {
  padding: 24px 28px 16px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}

.settings-header h3 {
  margin: 0;
  font-size: 22px;
  font-weight: 700;
  color: #fff;
  letter-spacing: -0.02em;
}

.settings-subtitle {
  margin: 6px 0 0;
  font-size: 13px;
  color: rgba(255, 255, 255, 0.5);
}

/* 标签页导航 */
.tabs-nav {
  display: flex;
  gap: 4px;
  padding: 0 24px;
  background: rgba(0, 0, 0, 0.15);
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}

.tab-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 18px;
  background: none;
  border: none;
  color: rgba(255, 255, 255, 0.5);
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
  transition:
    color 0.2s,
    background 0.2s;
  position: relative;
  border-radius: 8px 8px 0 0;
}

.tab-item svg {
  transition: transform 0.2s;
}

.tab-item:hover {
  color: rgba(255, 255, 255, 0.8);
  background: rgba(255, 255, 255, 0.03);
}

.tab-item.active {
  color: #fff;
  background: linear-gradient(180deg, rgba(59, 130, 246, 0.15) 0%, rgba(59, 130, 246, 0.05) 100%);
}

.tab-item.active::after {
  content: '';
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  height: 2px;
  background: linear-gradient(90deg, transparent, #3b82f6, transparent);
}

.tab-item.active svg {
  transform: scale(1.1);
}

/* 标签页内容 */
.tabs-content {
  flex: 1;
  overflow-y: auto;
  padding: 24px 28px;
  min-height: 320px;
  /* 滚动性能优化 */
  overscroll-behavior-y: auto;
  -webkit-overflow-scrolling: touch;
  will-change: scroll-position;
  contain: layout paint;
  /* 滚动行为 */
  scroll-behavior: smooth;
  /* 隐藏滚动条但保持功能 */
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.15) transparent;
}

/* 滚动条样式优化 */
.tabs-content::-webkit-scrollbar {
  width: 6px;
}

.tabs-content::-webkit-scrollbar-track {
  background: transparent;
}

.tabs-content::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.15);
  border-radius: 3px;
}

.tabs-content::-webkit-scrollbar-thumb:hover {
  background: rgba(255, 255, 255, 0.25);
}

.tab-panel {
  display: flex;
  flex-direction: column;
  gap: 24px;
  /* 渲染优化 */
  contain: content;
}

/* 配置管理分隔线 */
.config-divider {
  height: 1px;
  background: linear-gradient(
    90deg,
    transparent,
    rgba(255, 255, 255, 0.1) 20%,
    rgba(255, 255, 255, 0.1) 80%,
    transparent
  );
  margin: 8px 0;
}

.panel-section {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.hotkey-groups {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.hotkey-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.hotkey-group-title {
  color: rgba(255, 255, 255, 0.48);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0;
}

.hotkey-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 16px;
  width: 100%;
  min-height: 58px;
  padding: 10px 14px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.035);
  color: rgba(255, 255, 255, 0.86);
  cursor: pointer;
  text-align: left;
  transition:
    background 0.18s,
    border-color 0.18s;
}

.hotkey-row:hover,
.hotkey-row.recording {
  border-color: rgba(59, 130, 246, 0.5);
  background: rgba(59, 130, 246, 0.12);
}

.hotkey-meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.hotkey-meta strong {
  font-size: 14px;
  font-weight: 700;
  color: #fff;
}

.hotkey-meta small {
  overflow: hidden;
  color: rgba(255, 255, 255, 0.52);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hotkey-row kbd {
  min-width: 86px;
  padding: 7px 10px;
  border: 1px solid rgba(125, 211, 252, 0.24);
  border-radius: 5px;
  background: rgba(15, 23, 42, 0.56);
  color: #d8f3ff;
  font: 700 12px/1 'JetBrains Mono', 'Consolas', monospace;
  text-align: center;
}

.hotkey-row.recording kbd {
  border-color: rgba(245, 158, 11, 0.55);
  background: rgba(245, 158, 11, 0.14);
  color: #fef3c7;
}

.hotkey-actions {
  display: flex;
  justify-content: flex-end;
}

.section-title {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.85);
  padding-bottom: 10px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}

.section-title svg {
  opacity: 0.7;
}

/* 视频源卡片选择器: moved to VideoSourceManager component */

/* .source-card style moved to VideoSourceManager component */

/* 操作卡片 */
.action-card {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 16px 18px;
  background: rgba(0, 0, 0, 0.25);
  border: 1px solid rgba(255, 255, 255, 0.06);
  border-radius: 10px;
  cursor: pointer;
  transition:
    background 0.25s,
    border-color 0.25s,
    transform 0.25s;
  will-change: transform;
  width: 100%;
  text-align: left;
  color: inherit;
}

.action-card:hover {
  background: rgba(59, 130, 246, 0.08);
  border-color: rgba(59, 130, 246, 0.3);
  transform: translateX(4px);
}

.action-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  flex-shrink: 0;
  background: rgba(255, 255, 255, 0.04);
  border-radius: 10px;
  transition: background 0.25s;
}

.action-card:hover .action-icon {
  background: rgba(59, 130, 246, 0.15);
}

.action-icon svg {
  opacity: 0.6;
  transition:
    opacity 0.25s,
    stroke 0.25s;
}

.action-card:hover .action-icon svg {
  opacity: 1;
  stroke: #3b82f6;
}

.action-content {
  flex: 1;
}

.action-title {
  font-size: 14px;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.9);
  margin-bottom: 4px;
}

.action-desc {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.45);
}

.action-arrow {
  flex-shrink: 0;
  opacity: 0.3;
  transition:
    opacity 0.25s,
    transform 0.25s;
  will-change: transform;
}

.action-card:hover .action-arrow {
  opacity: 0.8;
  transform: translateX(4px);
}

/* 提示文本 */
.hint-text {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  background: rgba(59, 130, 246, 0.08);
  border: 1px solid rgba(59, 130, 246, 0.15);
  border-radius: 8px;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.6);
  line-height: 1.5;
}

.hint-text svg {
  flex-shrink: 0;
  opacity: 0.6;
  stroke: #3b82f6;
}

/* 底部栏 */
.settings-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 28px;
  background: rgba(0, 0, 0, 0.3);
  border-top: 1px solid rgba(255, 255, 255, 0.06);
}

.footer-info {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: rgba(255, 255, 255, 0.5);
}

.footer-info svg {
  opacity: 0.5;
}

.footer-info kbd {
  display: inline-block;
  padding: 2px 6px;
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 4px;
  font-family: 'Consolas', 'Monaco', monospace;
  font-size: 12px;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.8);
}

.footer-actions {
  display: flex;
  gap: 10px;
}

/* modal-button classes are defined in assets/modals.css */

/* HUD 编辑模式按钮 */
.hud-edit-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  transition: all 0.2s;
}

.hud-edit-btn svg {
  width: 14px;
  height: 14px;
  opacity: 0.7;
}

.hud-edit-btn.active {
  background: rgba(59, 130, 246, 0.3);
  border-color: rgba(59, 130, 246, 0.5);
  color: #60a5fa;
}

.hud-edit-btn.active svg {
  opacity: 1;
}

/* 路径输入组 */
/* path-input styles are defined in assets/main.css */

.modal-wide {
  width: 900px !important;
  max-width: 95vw;
}

.form-item {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.form-row-group {
  display: flex;
  gap: 12px;
  width: 100%;
}

.form-item.flex-1 {
  flex: 1;
  min-width: 0;
}

.form-item label {
  color: rgba(255, 255, 255, 0.7);
  font-size: 13px;
  font-weight: 500;
}

.form-item input {
  padding: 10px 14px;
  background: rgba(0, 0, 0, 0.25);
  border: 1px solid rgba(255, 255, 255, 0.08);
  color: #fff;
  border-radius: 8px;
  font-size: 13px;
  transition:
    border-color 0.2s,
    background 0.2s;
}

.form-item input:focus {
  outline: none;
  border-color: rgba(59, 130, 246, 0.5);
  background: rgba(0, 0, 0, 0.35);
}

/* MQTT 地址输入框和按钮组合 */
.input-with-button {
  display: flex;
  gap: 8px;
  align-items: center;
}

.input-with-button input {
  flex: 1;
}

.inline-action-btn {
  padding: 10px 20px;
  background: linear-gradient(135deg, #3b82f6 0%, #2563eb 100%);
  border: none;
  color: #fff;
  border-radius: 8px;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s;
  white-space: nowrap;
  box-shadow: 0 2px 8px rgba(59, 130, 246, 0.3);
}

.inline-action-btn:hover {
  background: linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%);
  box-shadow: 0 4px 12px rgba(59, 130, 246, 0.4);
  transform: translateY(-1px);
}

.inline-action-btn:active {
  transform: translateY(0);
}

.inline-action-btn.disconnect {
  background: linear-gradient(135deg, #dc2626 0%, #b91c1c 100%);
  box-shadow: 0 2px 8px rgba(220, 38, 38, 0.3);
}

.inline-action-btn.disconnect:hover {
  background: linear-gradient(135deg, #b91c1c 0%, #991b1b 100%);
  box-shadow: 0 4px 12px rgba(220, 38, 38, 0.4);
}

.input-hint {
  display: block;
  margin-top: 4px;
  font-size: 11px;
  color: rgba(255, 255, 255, 0.4);
  font-style: italic;
}

.input-hint.warning {
  color: #fbbf24;
}

.checkbox-item {
  display: flex;
  align-items: center;
  gap: 10px;
  user-select: none;
}

.checkbox-item label {
  color: var(--ev-c-text-2);
  cursor: pointer;
}

.checkbox-item input {
  cursor: pointer;
}

.radio-group {
  display: flex;
  gap: 16px;
  margin-top: 4px;
}

.radio-item {
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  color: var(--ev-c-text-2);
}

.radio-item input[type='radio'] {
  cursor: pointer;
}

.radio-item span {
  font-size: 13px;
}

/* path-input-group, path-input and browse-btn styles are defined in assets/main.css */

/* 滑块组样式 */
.slider-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 16px;
}

.slider-label {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 13px;
  color: var(--ev-c-text-2);
  font-weight: 500;
}

.label-text {
  color: #e5e7eb;
}

.label-value {
  font-family: 'Courier New', monospace;
  color: #60a5fa;
  font-weight: 600;
  font-size: 14px;
}

.slider {
  width: 100%;
  height: 6px;
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.08);
  outline: none;
  -webkit-appearance: none;
  appearance: none;
  cursor: pointer;
  transition: background 0.2s;
}

.slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: linear-gradient(135deg, #3b82f6, #2563eb);
  cursor: pointer;
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.3);
  transition:
    transform 0.2s,
    box-shadow 0.2s;
}

.slider::-webkit-slider-thumb:hover {
  transform: scale(1.2);
  box-shadow: 0 0 0 4px rgba(59, 130, 246, 0.2);
}

.slider::-moz-range-thumb {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: linear-gradient(135deg, #3b82f6, #2563eb);
  cursor: pointer;
  border: none;
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.3);
  transition:
    transform 0.2s,
    box-shadow 0.2s;
}

.slider::-moz-range-thumb:hover {
  transform: scale(1.2);
  box-shadow: 0 0 0 4px rgba(59, 130, 246, 0.2);
}

.slider:hover {
  background: rgba(255, 255, 255, 0.12);
}

.slider-hint {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.4);
  font-style: italic;
}

/* 编码类型选择样式 -> 现在使用 main.css 中的 .codec-select */

/* codec-select option moved to assets/main.css */

.codec-hint {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.5);
  margin-top: 6px;
  line-height: 1.4;
}

.codec-warning {
  color: #f3c86a;
}

/* Toggle 开关样式 */
.toggle-option {
  margin-bottom: 12px;
}

.toggle-label {
  display: flex;
  align-items: center;
  gap: 10px;
  cursor: pointer;
}

.toggle-input {
  display: none;
}

.toggle-switch {
  position: relative;
  width: 44px;
  height: 22px;
  background: rgba(255, 255, 255, 0.1);
  border-radius: 11px;
  transition: background 0.2s;
}

.toggle-switch::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 18px;
  height: 18px;
  background: rgba(255, 255, 255, 0.7);
  border-radius: 50%;
  transition: transform 0.2s;
}

.toggle-input:checked + .toggle-switch {
  background: rgba(102, 187, 106, 0.6);
}

.toggle-input:checked + .toggle-switch::after {
  transform: translateX(22px);
  background: #66bb6a;
}

.toggle-text {
  font-size: 13px;
  color: rgba(255, 255, 255, 0.85);
}

/* 编码状态显示 */
.encode-status {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
  padding: 8px 12px;
  background: rgba(255, 255, 255, 0.05);
  border-radius: 6px;
}

.encode-status .status-label {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.6);
}

.encode-status .status-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 3px 8px;
  border-radius: 4px;
}

.encode-status .status-badge.gpu {
  background: rgba(102, 187, 106, 0.2);
  color: #66bb6a;
}

.encode-status .status-badge.cpu {
  background: rgba(255, 193, 7, 0.2);
  color: #ffc107;
}

.encode-status .status-badge.pipe {
  background: rgba(33, 150, 243, 0.2);
  color: #2196f3;
}

/* UDP 图传设置样式 */
.form-grid-2col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin-bottom: 16px;
}

.udp-status-section {
  margin-top: 16px;
  padding: 12px 16px;
  background: rgba(0, 0, 0, 0.2);
  border: 1px solid rgba(255, 255, 255, 0.06);
  border-radius: 10px;
}

.status-row-inline {
  display: flex;
  align-items: center;
  gap: 10px;
}

.status-row-inline .status-label {
  font-size: 13px;
  color: rgba(255, 255, 255, 0.6);
}

.udp-status {
  font-size: 12px;
  font-weight: 600;
  padding: 4px 12px;
  border-radius: 6px;
}

.udp-status.connected {
  background: rgba(34, 197, 94, 0.2);
  color: #4ade80;
}

.udp-status.connecting {
  background: rgba(251, 191, 36, 0.2);
  color: #fbbf24;
  animation: pulse 1.5s infinite;
}

.udp-status.disconnected {
  background: rgba(156, 163, 175, 0.2);
  color: #9ca3af;
}

.udp-status.error {
  background: rgba(239, 68, 68, 0.2);
  color: #f87171;
}

.udp-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(72px, 1fr));
  gap: 12px;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px dashed rgba(255, 255, 255, 0.08);
}

.stat-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.stat-label {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.45);
}

.stat-value {
  font-size: 14px;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.9);
  font-family: 'Consolas', 'Monaco', monospace;
}

.udp-control-buttons {
  display: flex;
  gap: 10px;
  margin-top: 16px;
}

.udp-btn {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 10px 16px;
  border: none;
  border-radius: 8px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition:
    background 0.2s,
    border-color 0.2s,
    transform 0.2s;
  will-change: transform;
}

.udp-btn.start {
  background: linear-gradient(135deg, rgba(34, 197, 94, 0.2), rgba(22, 163, 74, 0.3));
  color: #4ade80;
  border: 1px solid rgba(34, 197, 94, 0.3);
}

.udp-btn.start:hover:not(:disabled) {
  background: linear-gradient(135deg, rgba(34, 197, 94, 0.3), rgba(22, 163, 74, 0.4));
  border-color: rgba(34, 197, 94, 0.5);
  transform: translateY(-1px);
}

.udp-btn.stop {
  background: linear-gradient(135deg, rgba(239, 68, 68, 0.2), rgba(220, 38, 38, 0.3));
  color: #f87171;
  border: 1px solid rgba(239, 68, 68, 0.3);
}

.udp-btn.stop:hover:not(:disabled) {
  background: linear-gradient(135deg, rgba(239, 68, 68, 0.3), rgba(220, 38, 38, 0.4));
  border-color: rgba(239, 68, 68, 0.5);
  transform: translateY(-1px);
}

.udp-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
  transform: none !important;
}

/* MQTT 样式 */
.mqtt-status-section {
  margin-top: 16px;
  padding: 12px 16px;
  background: rgba(0, 0, 0, 0.2);
  border: 1px solid rgba(255, 255, 255, 0.06);
  border-radius: 10px;
}

.mqtt-status {
  font-size: 12px;
  font-weight: 600;
  padding: 4px 12px;
  border-radius: 6px;
}

.mqtt-status.connected {
  background: rgba(34, 197, 94, 0.2);
  color: #4ade80;
}

.mqtt-status.connecting {
  background: rgba(251, 191, 36, 0.2);
  color: #fbbf24;
  animation: pulse 1.5s infinite;
}

.mqtt-status.disconnected {
  background: rgba(156, 163, 175, 0.2);
  color: #9ca3af;
}

.mqtt-status.error {
  background: rgba(239, 68, 68, 0.2);
  color: #f87171;
}

.mqtt-stats {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px dashed rgba(255, 255, 255, 0.08);
}

.mqtt-control-buttons {
  display: flex;
  gap: 10px;
  margin-top: 16px;
}

.mqtt-btn {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 10px 16px;
  border: none;
  border-radius: 8px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition:
    background 0.2s,
    border-color 0.2s,
    transform 0.2s;
  will-change: transform;
}

.mqtt-btn.start {
  background: linear-gradient(135deg, rgba(59, 130, 246, 0.2), rgba(37, 99, 235, 0.3));
  color: #60a5fa;
  border: 1px solid rgba(59, 130, 246, 0.3);
}

.mqtt-btn.start:hover:not(:disabled) {
  background: linear-gradient(135deg, rgba(59, 130, 246, 0.3), rgba(37, 99, 235, 0.4));
  border-color: rgba(59, 130, 246, 0.5);
  transform: translateY(-1px);
}

.mqtt-btn.stop {
  background: linear-gradient(135deg, rgba(239, 68, 68, 0.2), rgba(220, 38, 38, 0.3));
  color: #f87171;
  border: 1px solid rgba(239, 68, 68, 0.3);
}

.mqtt-btn.stop:hover:not(:disabled) {
  background: linear-gradient(135deg, rgba(239, 68, 68, 0.3), rgba(220, 38, 38, 0.4));
  border-color: rgba(239, 68, 68, 0.5);
  transform: translateY(-1px);
}

.mqtt-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
  transform: none !important;
}

.readonly-input {
  background: rgba(0, 0, 0, 0.3) !important;
  color: rgba(255, 255, 255, 0.5) !important;
  cursor: default !important;
}

.checkbox-item {
  margin-top: 8px;
}

.checkbox-label {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  font-size: 13px;
  color: rgba(255, 255, 255, 0.8);
}

.checkbox-label input[type='checkbox'] {
  width: 16px;
  height: 16px;
  accent-color: #3b82f6;
  cursor: pointer;
}

/* 本地 Broker 样式 */
.local-broker-section {
  margin-bottom: 16px;
  padding: 12px;
  background: rgba(59, 130, 246, 0.08);
  border: 1px solid rgba(59, 130, 246, 0.2);
  border-radius: 8px;
}

.local-broker-config {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px dashed rgba(255, 255, 255, 0.1);
}

.inline-form {
  display: flex;
  align-items: center;
  gap: 10px;
}

.inline-form label {
  white-space: nowrap;
  font-size: 13px;
  color: rgba(255, 255, 255, 0.7);
}

.port-input {
  width: 100px !important;
  text-align: center;
}

.broker-status-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 3px 10px;
  border-radius: 4px;
  white-space: nowrap;
}

.broker-status-badge.running {
  background: rgba(34, 197, 94, 0.2);
  color: #4ade80;
}

.broker-status-badge.starting {
  background: rgba(251, 191, 36, 0.2);
  color: #fbbf24;
  animation: pulse 1.5s infinite;
}

.broker-status-badge.stopped {
  background: rgba(156, 163, 175, 0.2);
  color: #9ca3af;
}

.broker-status-badge.error {
  background: rgba(239, 68, 68, 0.2);
  color: #f87171;
}

.local-broker-hint {
  margin-top: 8px;
  font-size: 11px;
  color: rgba(255, 255, 255, 0.45);
  line-height: 1.4;
}

/* 重命名模态框样式 */
.rename-modal {
  width: 360px !important;
  max-width: 90vw;
  padding: 20px !important;
}

.rename-body {
  display: flex;
  flex-direction: column;
  gap: 20px;
  margin-top: 10px;
}

.rename-input {
  width: 100%;
  padding: 10px;
  background: rgba(0, 0, 0, 0.3);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 4px;
  color: #fff;
  font-size: 14px;
  outline: none;
  transition: border-color 0.2s;
}

.rename-input:focus {
  border-color: #3b82f6;
}

.rename-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}

.btn-secondary {
  padding: 8px 16px;
  background: rgba(255, 255, 255, 0.1);
  border: none;
  border-radius: 4px;
  color: #fff;
  cursor: pointer;
  transition: background 0.2s;
}

.btn-secondary:hover {
  background: rgba(255, 255, 255, 0.2);
}

.btn-primary {
  padding: 8px 16px;
  background: #3b82f6;
  border: none;
  border-radius: 4px;
  color: #fff;
  cursor: pointer;
  transition: background 0.2s;
}

.btn-primary:hover {
  background: #2563eb;
}

/* 底部按键提示 */
.key-hint-footer {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  font-size: 12px;
  color: #64748b;
}

.key-hint-footer kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  background: rgba(255, 255, 255, 0.1);
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 4px;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  color: #94a3b8;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
}
</style>
