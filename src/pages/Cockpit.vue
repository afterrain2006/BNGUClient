<script setup lang="ts">
import {
  ref,
  onMounted,
  onUnmounted,
  computed,
  onActivated,
  onDeactivated,
  watch
} from 'vue'
import { storeToRefs } from 'pinia'
import CrosshairSettings, { type CrosshairConfig } from '@/ui/settings/CrosshairSettings.vue'
import AmmoPurchaseMenu from '@/ui/control/AmmoPurchaseMenu.vue'
import RemoteAmmoPurchaseMenu from '@/ui/control/RemoteAmmoPurchaseMenu.vue'
import RoboControl from '@/ui/control/RoboControl.vue'
import CockpitOverlay from '@/ui/cockpit/CockpitOverlay.vue'
import CockpitViewport from '@/ui/cockpit/CockpitViewport.vue'
import CockpitSettingsDialog from '@/ui/cockpit/CockpitSettingsDialog.vue'
import CockpitHudWorkspace from '@/ui/hud/CockpitHudWorkspace.vue'
import {
  useCockpitVideo,
  MIN_ZOOM,
  normalizeVideoZoom
} from '@/ui/cockpit/useCockpitVideo'
import { useCockpitInput } from '@/ui/cockpit/useCockpitInput'
import { useCockpitHud } from '@/ui/hud/useCockpitHud'
import RobotActionHint from '@/ui/control/RobotActionHint.vue'
import type { RobotConfigFile, RobotConfigResult } from '@/config/robot-config'

// 导入 Pinia Store 与会话控制器
import { useDashboardStore } from '@/state'
import { useTelemetryView } from '@/telemetry/useTelemetryView'
import { useRobotSelectionStore } from '@/state/ui/robotSelectionStore'
import { useConnectionStore } from '@/state/telemetry/connectionStore'
import { competitionRuleManager } from '@/app/competitionRules'
import { mqttSessionController } from '@/app/rm2026RuleLifecycle'
import { formatMqttBrokerUrl } from '@/communication/mqtt/mqttEndpoint'

const props = withDefaults(
  defineProps<{
    interactionBlocked?: boolean
    focusMode?: boolean
    workbenchMode?: boolean
    customHudMode?: boolean
  }>(),
  {
    interactionBlocked: false,
    focusMode: false,
    workbenchMode: false,
    customHudMode: false
  }
)

const store = useDashboardStore()
const telemetry = useTelemetryView()
const robotSelection = useRobotSelectionStore()
const connectionStore = useConnectionStore()
const activeRule = computed(() => competitionRuleManager.activeRule.value)
const activeOperatorPosition = computed(() => competitionRuleManager.activeOperatorPosition.value)
const mqttTeardownInProgress = computed(() => mqttSessionController.state.teardownInProgress)

const {
  isSettingsVisible,
  isCrosshairSettingsVisible,
  isAmmoPurchaseVisible,
  isRemoteAmmoPurchaseVisible,
  isHudInteractive,
  isDrawingMode,
  mqttStatus,
  useLocalBroker,
  localBrokerPort,
  localBrokerStatus,
  robotTypes,
  selectedRobot,
  remainingAmmo,
  exchangeableAmmo
} = storeToRefs(store)

const mqttConfig = computed({
  get: () => store.mqttConfig,
  set: (val) => {
    store.mqttConfig = val
  }
})

let mqttAutoConnectAttempted = false
const mqttActiveClientId = ref<string | null>(null)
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

// ==================== 一、常驻视频层 ====================
const cockpitVideo = useCockpitVideo()
const {
  videoZoom,
  udpNativeActive,
  codecOptions,
  udpDecoderBackendLabel,
  udpOutputResolutionLabel,
  handleVideoConnected,
  connect,
  zoomIn: handleZoomIn,
  zoomOut: handleZoomOut,
  resetZoom
} = cockpitVideo

// ==================== 组件引用 ====================
const roboControlRef = ref<InstanceType<typeof RoboControl> | null>(null)
const settingsDialogRef = ref<InstanceType<typeof CockpitSettingsDialog> | null>(null)
const robotActionHintRef = ref<InstanceType<typeof RobotActionHint> | null>(null)

// ==================== 三、HUD 与编辑工作台模块 ====================
const cockpitHud = useCockpitHud({
  getCurrentConfigFilename: () => settingsDialogRef.value?.currentConfigFilename || ''
})
const {
  contextMenu,
  renameModal,
  dismissContextMenu,
  dismissRenameModal,
  getCurrentDashboardConfig,
  handleDashboardConfigLoaded,
  handleDashboardConfigChanged,
  initializeHudTemplates
} = cockpitHud

// ==================== 二、集中式输入与焦点规则模块 ====================
const cockpitInput = useCockpitInput({
  interactionBlocked: computed(() => props.interactionBlocked),
  workbenchMode: computed(() => props.workbenchMode),
  isRenameModalVisible: computed(() => renameModal.visible),
  isContextMenuVisible: computed(() => contextMenu.value.visible),
  isAssemblyMenuOpen: computed(() => Boolean(robotActionHintRef.value?.isAssemblyMenuOpen)),
  isDartTargeting: computed(() => Boolean(robotActionHintRef.value?.isDartTargeting)),
  dismissRenameModal,
  dismissContextMenu,
  dismissRobotActionOverlay: () => Boolean(robotActionHintRef.value?.dismissOverlay()),
  exitCapture: () => {
    roboControlRef.value?.exitCapture()
  },
  onZoomIn: handleZoomIn,
  onZoomOut: handleZoomOut,
  onZoomReset: () => {
    if (videoZoom.value > MIN_ZOOM) {
      resetZoom()
      return true
    }
    return false
  }
})

const {
  isRoboControlEnabled,
  isControlBarVisible,
  isRobotActionHintEnabled,
  isMouseCaptured,
  controlOutput,
  armControl,
  releaseControl,
  openSettings,
  dismissOverlay,
  handleRoboControlFrame,
  handleCaptureChange,
  globalHotkeys,
  recordingHotkeyAction,
  viewportHotkeyLabels,
  formatHotkey,
  startHotkeyRecording,
  handleHotkeyRecorderKeydown,
  resetGlobalHotkeys
} = cockpitInput

defineExpose({ releaseControl, openSettings, dismissOverlay })

const stopSessionConnectionSub = mqttSessionController.onConnectionStateChange((snapshot) => {
  mqttStatus.value = snapshot.status
  mqttActiveClientId.value = snapshot.connected ? snapshot.activeClientId : null
})

const stopSessionInvalidateSub = mqttSessionController.onInvalidateSessionData(() => {
  store.clearMqttMessages()
})

// ==================== 驾驶舱动作与连接意图执行 ====================
function handleRobotConfigLoaded(config: RobotConfigResult | null): void {
  currentRobotConfig.value = config
  console.log('[Dashboard] 机器人配置已加载:', config?.type)
}

function handleRobotChange(robotName: string): void {
  selectedRobot.value = robotName
  void robotSelection.selectRobot(robotName)
  console.log('[Dashboard] 机器人选择已更新:', robotName)
}

async function connectMqtt(options: { auto?: boolean; reason?: string } = {}): Promise<void> {
  if (!window.api?.mqtt) {
    console.error('[MQTT] API 不可用')
    return
  }

  const endpointPort = useLocalBroker.value ? localBrokerPort.value : mqttConfig.value.port
  const brokerUrl = useLocalBroker.value
    ? formatMqttBrokerUrl('127.0.0.1', localBrokerPort.value)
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
      port: endpointPort,
      username: mqttConfig.value.username || undefined,
      password: mqttConfig.value.password || undefined
    },
    options
  )
}

async function disconnectMqtt(): Promise<void> {
  if (!window.api?.mqtt) {
    return
  }
  await mqttSessionController.disconnect('manual-disconnect')
}

function handleConnectAndClose(): void {
  void connect()
  isSettingsVisible.value = false
}

function handleAmmoPurchase(amount: number): void {
  const actualAmount = Math.min(amount, exchangeableAmmo.value)
  exchangeableAmmo.value -= actualAmount
  remainingAmmo.value += actualAmount
  console.log(`[Dashboard] 购买弹丸: ${actualAmount} 发，剩余可兑换: ${exchangeableAmmo.value}`)
}

function handleRemoteAmmoPurchase(amount: number): void {
  console.log(`[Dashboard] 远程购买弹丸请求: ${amount} 发`)
}

function handleRobotAction(action: string, params?: Record<string, unknown>): void {
  console.log('[Dashboard] 机器人操作:', action, params)

  switch (action) {
    case 'hero-deploy':
    case 'engineer-assembly-menu':
    case 'engineer-start-assembly':
    case 'engineer-cancel-assembly':
    case 'infantry-power-rune':
    case 'drone-air-support':
    case 'drone-dart-fire':
      break
    default:
      console.warn('[Dashboard] 未知机器人操作:', action)
  }
}

function handleReload(): void {
  console.log('[Dashboard] 重新加载功能暂未实现')
}

// ==================== 生命周期钩子 ====================
watch(
  () => telemetry.currentRobotType,
  (robotName) => {
    if (robotName && selectedRobot.value !== robotName) {
      selectedRobot.value = robotName
      console.log('[Dashboard] Robot selection synced from MQTT server:', robotName)
    }
  }
)

let mqttStatusCleanup: (() => void) | null = null
let mqttBrokerStatusCleanup: (() => void) | null = null

onMounted(async () => {
  console.log('[Dashboard] 组件已挂载')

  await initializeHudTemplates()

  if (window.api?.mqtt?.onStatus) {
    mqttStatusCleanup = window.api.mqtt.onStatus(
      (data: {
        status: string
        connected: boolean
        reconnectAttempt?: number
        clientId: string | null
        revision: number
      }) => {
        console.log('[MQTT] 状态变化:', data.status)
        mqttSessionController.reconcileStatus(data)
      }
    )
  }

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

  if (window.api?.mqtt?.getLocalBrokerStatus) {
    try {
      const brokerState = await window.api.mqtt.getLocalBrokerStatus()
      localBrokerStatus.value = brokerState.status as 'stopped' | 'starting' | 'running' | 'error'
      localBrokerPort.value = brokerState.port
    } catch (error) {
      console.warn('[Dashboard] 获取本地 Broker 状态失败:', error)
    }
  }

  cockpitInput.attachWindowListeners()

  try {
    if (window.api?.getRobotConfig) {
      robotConfig.value = await window.api.getRobotConfig()
      console.log('[Dashboard] 机器人配置加载成功:', robotConfig.value)
    }
  } catch (error) {
    console.warn('[Dashboard] 无法加载机器人配置:', error)
  }

  try {
    if (window.api?.getRobotTypes) {
      robotTypes.value = await window.api.getRobotTypes()
      if (robotTypes.value.length > 0) {
        selectedRobot.value = robotTypes.value[0]
        console.log('[Dashboard] 默认选择机器人:', selectedRobot.value)
      }
    }
  } catch (error) {
    console.warn('[Dashboard] 无法加载机器人类型:', error)
  }

  const { benchmarkMode } = await cockpitVideo.initialize()
  if (
    !benchmarkMode &&
    window.api?.mqtt &&
    !mqttAutoConnectAttempted &&
    mqttStatus.value !== 'connected'
  ) {
    mqttAutoConnectAttempted = true
    void connectMqtt({ auto: true })
  }
})

onUnmounted(() => {
  stopSessionConnectionSub()
  stopSessionInvalidateSub()
  cockpitInput.dispose()
  console.log('[Dashboard] 组件卸载中...')

  if (mqttStatusCleanup) {
    mqttStatusCleanup()
    mqttStatusCleanup = null
  }
  if (mqttBrokerStatusCleanup) {
    mqttBrokerStatusCleanup()
    mqttBrokerStatusCleanup = null
  }

  cockpitVideo.dispose()
})

onActivated(() => {
  console.log('[Dashboard] 组件激活')
  cockpitInput.attachWindowListeners()
  cockpitVideo.activate()
})

onDeactivated(() => {
  console.log('[Dashboard] 组件失活')
  cockpitInput.detachWindowKeyListener()
  cockpitVideo.deactivate()
})
</script>

<template>
  <div class="dashboard-root" :class="{ 'native-video': udpNativeActive }">
    <!-- 一、常驻视频层 -->
    <CockpitViewport
      :video="cockpitVideo"
      :crosshair-config="crosshairConfig"
      :workbench-mode="props.workbenchMode"
      :is-hud-interactive="isHudInteractive"
      :zoom-reset-key-label="formatHotkey(globalHotkeys.zoomReset)"
      :hotkey-labels="viewportHotkeyLabels"
      @open-settings="openSettings"
    />

    <!-- 三、紧凑 HUD 与自定义面板/绘图工作台 -->
    <CockpitOverlay
      v-if="!props.customHudMode && !props.workbenchMode && !isHudInteractive && !isDrawingMode"
      :focus-mode="props.focusMode"
    />
    <CockpitHudWorkspace
      :hud="cockpitHud"
      :video-zoom="videoZoom"
      :focus-mode="props.focusMode"
      :workbench-mode="props.workbenchMode"
      :custom-hud-mode="props.customHudMode"
      @update:video-zoom="videoZoom = normalizeVideoZoom($event)"
      @robot-config-loaded="handleRobotConfigLoaded"
    />

    <!-- 二、设置与业务菜单弹窗层 -->
    <CockpitSettingsDialog
      ref="settingsDialogRef"
      :visible="isSettingsVisible"
      :codec-options="codecOptions"
      :udp-decoder-backend-label="udpDecoderBackendLabel"
      :udp-output-resolution-label="udpOutputResolutionLabel"
      :mqtt-active-client-id="mqttActiveClientId"
      :global-hotkeys="globalHotkeys"
      :recording-hotkey-action="recordingHotkeyAction"
      :get-current-dashboard-config="getCurrentDashboardConfig"
      @close="isSettingsVisible = false"
      @apply-and-connect="handleConnectAndClose"
      @connect-mqtt="connectMqtt()"
      @disconnect-mqtt="disconnectMqtt"
      @video-connected="handleVideoConnected"
      @robot-change="handleRobotChange"
      @open-crosshair-settings="isCrosshairSettingsVisible = true"
      @toggle-hud-edit="isHudInteractive = !isHudInteractive"
      @reload-ui="handleReload"
      @start-hotkey-recording="startHotkeyRecording"
      @hotkey-recorder-keydown="handleHotkeyRecorderKeydown"
      @reset-global-hotkeys="resetGlobalHotkeys"
      @dashboard-config-loaded="handleDashboardConfigLoaded"
      @dashboard-config-changed="handleDashboardConfigChanged"
    />

    <!-- 准星设置弹窗 -->
    <Transition name="modal-fade">
      <div
        v-if="isCrosshairSettingsVisible"
        class="modal-backdrop"
        @click="isCrosshairSettingsVisible = false"
      >
        <div class="modal-content modal-wide" @click.stop>
          <button
            class="modal-close-btn"
            title="Close"
            @click="isCrosshairSettingsVisible = false"
          >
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

    <!-- 二、机器人键鼠操控与特殊动作输入层 -->
    <div v-if="isControlBarVisible" class="cockpit-control" :class="{ captured: isMouseCaptured }">
      <button
        :disabled="!connectionStore.connected || mqttTeardownInProgress || isMouseCaptured"
        @click="armControl"
      >
        {{ isMouseCaptured ? '键鼠控制已启用' : '启用键鼠控制' }}
      </button>
      <span>{{
        isMouseCaptured
          ? 'Esc 菜单 / 按住 Backspace 临时释放'
          : connectionStore.connected
            ? '返回视野后需手动启用'
            : '请先建立 MQTT 连接'
      }}</span>
    </div>
    <RoboControl
      ref="roboControlRef"
      :input-policy="controlOutput.rule.inputPolicy"
      :enabled="isRoboControlEnabled"
      :hud-edit-mode="isHudInteractive"
      @control-frame="handleRoboControlFrame"
      @capture-change="handleCaptureChange"
    />

    <!-- K 键机器人特殊操作提示 -->
    <RobotActionHint
      ref="robotActionHintRef"
      :enabled="isRobotActionHintEnabled"
      @action="handleRobotAction"
    />
  </div>
</template>

<style scoped>
.cockpit-control button {
  padding: 10px 18px;
  border: 1px solid #b1dfe580;
  border-radius: 3px;
  background: #b1dfe5;
  color: #142a35;
  font-size: 12px;
  cursor: pointer;
}
.cockpit-control button:hover:not(:disabled) {
  background: #d0f0f4;
}
.cockpit-control {
  position: absolute;
  z-index: 70;
  bottom: 52px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  flex-direction: column;
  gap: 8px;
  font-size: 10px;
  color: #8ea9b5;
}
.cockpit-control button:disabled {
  cursor: default;
  color: #81959c;
  background: #0e1c24cc;
  border-color: #385460;
}
.cockpit-control.captured {
  pointer-events: none;
}
.cockpit-control.captured button {
  color: #b7dabb;
}
.cockpit-control button:focus-visible {
  outline: 2px solid #d0f0f4;
  outline-offset: 4px;
}
@media (max-width: 700px) {
  .cockpit-control {
    bottom: 12px;
  }
  .cockpit-control span {
    display: none;
  }
}

.dashboard-root {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: #000;
  transform: translateZ(0);
  contain: layout style paint;
}
.dashboard-root.native-video {
  background: transparent;
}

.modal-wide {
  width: 900px !important;
  max-width: 95vw;
}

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
