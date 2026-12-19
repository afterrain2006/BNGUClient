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
import type { WizardStepKey } from '@core/rules/configSchema'
import CrosshairSettings, { type CrosshairConfig } from '@/ui/settings/CrosshairSettings.vue'
import AmmoPurchaseMenu from '@/ui/control/AmmoPurchaseMenu.vue'
import RemoteAmmoPurchaseMenu from '@/ui/control/RemoteAmmoPurchaseMenu.vue'
import RoboControl from '@/ui/control/RoboControl.vue'
import CockpitOverlay from '@/ui/cockpit/CockpitOverlay.vue'
import CockpitViewport from '@/ui/cockpit/CockpitViewport.vue'
import SetupWizardDialog from '@/ui/setup/SetupWizardDialog.vue'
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
import { sameUdpSnapshot, type ValidatedUdpSnapshot } from '@/communication/udp/udpEndpoint'

// 导入 Pinia Store、配置向导 Store 与会话控制器
import { useDashboardStore } from '@/state'
import { useTelemetryView } from '@/telemetry/useTelemetryView'
import { useRobotSelectionStore } from '@/state/ui/robotSelectionStore'
import { useConnectionStore } from '@/state/telemetry/connectionStore'
import { competitionRuleManager } from '@/app/competitionRules'
import { mqttSessionController } from '@/app/mqttSessionLifecycle'
import { setupConfigStore } from '@/app/setupConfigStore'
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

const emit = defineEmits<{
  (e: 'open-custom-settings'): void
}>()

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
const wizardStep = ref<WizardStepKey>('rule')
const currentConfigFilename = ref('')
const mqttActiveClientId = computed(() => connectionStore.activeClientId)
const robotConfig = ref<RobotConfigFile | null>(null)
const currentRobotConfig = ref<RobotConfigResult | null>(null)

function getMqttClientIdForConnection(): string | undefined {
  const derivedClientId = setupConfigStore.derivedOperatorIdentity.value?.clientId
  const posClientId = derivedClientId ?? activeOperatorPosition.value?.clientId
  if (!posClientId) return undefined
  return activeRule.value.parseClientId(posClientId) !== null ? posClientId : undefined
}

// 同步配置向导 Store 到 Pinia 运行视图状态（单向由共享配置驱动，不持久化密码与运行态）
watch(
  [
    activeRule,
    activeOperatorPosition,
    () => setupConfigStore.draft.common.mqtt.brokerUrl,
    () => setupConfigStore.draft.common.mqtt.port,
    () => setupConfigStore.draft.common.mqtt.username,
    () => setupConfigStore.derivedOperatorIdentity.value?.clientId
  ],
  ([rule, position, brokerUrl, port, username, derivedClientId]) => {
    const parsedPort =
      typeof port === 'number' && Number.isFinite(port) ? port : store.mqttConfig.port
    mqttConfig.value = {
      ...mqttConfig.value,
      brokerUrl,
      port: parsedPort,
      username,
      clientId: derivedClientId ?? position?.clientId ?? '',
      topics: [...rule.defaultMqttConfig.topics]
    }
  },
  { immediate: true }
)

watch(
  () => setupConfigStore.draft.common.udp,
  (udpDraft) => {
    const numericPort =
      typeof udpDraft.port === 'number' && Number.isFinite(udpDraft.port)
        ? udpDraft.port
        : store.udpConfig.port
    store.videoSource = udpDraft.videoSource
    store.selectedCameraId = udpDraft.selectedCameraId
    store.videoFilePath = udpDraft.videoFilePath
    store.udpConfig = {
      host: udpDraft.host,
      sourceHost: udpDraft.sourceHost,
      port: numericPort,
      bufferSize: udpDraft.bufferSize,
      codec: udpDraft.codec,
      renderer: udpDraft.renderer
    }
  },
  { immediate: true, deep: true }
)

watch(
  () => setupConfigStore.draft.common.display.debugMode,
  (debugMode) => {
    if (store.isDebugMode !== debugMode) {
      store.isDebugMode = debugMode
    }
  },
  { immediate: true }
)

watch(
  () => store.isDebugMode,
  (debugMode) => {
    if (setupConfigStore.draft.common.display.debugMode !== debugMode) {
      setupConfigStore.updateDisplayDraft({ debugMode })
    }
  }
)

watch(
  () => setupConfigStore.activeRuleDraft.value.viewRobotName,
  (viewRobotName) => {
    if (viewRobotName && selectedRobot.value !== viewRobotName) {
      selectedRobot.value = viewRobotName
      void robotSelection.selectRobot(viewRobotName)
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
  udpRuntimePhase,
  udpRuntimeLabel,
  udpLastError,
  handleVideoConnected,
  startUdpWithSnapshot,
  stopUdpStream,
  setVideoZoom,
  zoomIn: handleZoomIn,
  zoomOut: handleZoomOut,
  resetZoom
} = cockpitVideo

setVideoZoom(setupConfigStore.draft.common.display.videoZoom)

watch(videoZoom, (zoom) => {
  if (Math.abs(setupConfigStore.draft.common.display.videoZoom - zoom) > 0.001) {
    setupConfigStore.updateDisplayDraft({ videoZoom: zoom })
  }
})

// ==================== 组件引用 ====================
const roboControlRef = ref<InstanceType<typeof RoboControl> | null>(null)
const setupWizardRef = ref<InstanceType<typeof SetupWizardDialog> | null>(null)
const robotActionHintRef = ref<InstanceType<typeof RobotActionHint> | null>(null)

// ==================== 三、HUD 与编辑工作台模块 ====================
const cockpitHud = useCockpitHud({
  getCurrentConfigFilename: () => currentConfigFilename.value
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
  dismissOverlay,
  handleRoboControlFrame,
  handleCaptureChange,
  globalHotkeys,
  recordingHotkeyAction,
  viewportHotkeyLabels,
  formatHotkey,
  startHotkeyRecording,
  cancelHotkeyRecording,
  handleHotkeyRecorderKeydown,
  resetGlobalHotkeys
} = cockpitInput

function mapToWizardStep(
  stepOrTab?: WizardStepKey | 'video' | 'network' | 'robot' | 'display' | 'hotkeys'
): WizardStepKey {
  switch (stepOrTab) {
    case 'rule':
    case 'identity':
    case 'mqtt':
    case 'udp':
    case 'confirm':
      return stepOrTab
    case 'robot':
      return 'identity'
    case 'network':
      return 'mqtt'
    case 'video':
      return 'udp'
    case 'display':
    case 'hotkeys':
      return 'confirm'
    default:
      return wizardStep.value || 'rule'
  }
}

function openSettings(
  stepOrTab?: WizardStepKey | 'video' | 'network' | 'robot' | 'display' | 'hotkeys'
): void {
  releaseControl()
  wizardStep.value = mapToWizardStep(stepOrTab)
  isSettingsVisible.value = true
}

function openCrosshairSettings(): void {
  releaseControl()
  isCrosshairSettingsVisible.value = true
}

function toggleHudEdit(): void {
  isHudInteractive.value = !isHudInteractive.value
}

function setCurrentDashboardConfigFilename(filename: string): void {
  currentConfigFilename.value = filename
}

function isRecordingHotkey(): boolean {
  return recordingHotkeyAction.value !== null
}

// ==================== 驾驶舱动作与连接意图执行 ====================
function handleRobotConfigLoaded(config: RobotConfigResult | null): void {
  currentRobotConfig.value = config
  console.log('[Dashboard] 机器人配置已加载:', config?.type)
}

function handleRobotChange(robotName: string): void {
  selectedRobot.value = robotName
  setupConfigStore.updateRuleField('viewRobotName', robotName)
  void robotSelection.selectRobot(robotName)
  console.log('[Dashboard] 机器人选择已更新:', robotName)
}

async function connectMqtt(options: { auto?: boolean; reason?: string } = {}): Promise<void> {
  if (!window.api?.mqtt) {
    console.error('[MQTT] API 不可用')
    return
  }

  if (!useLocalBroker.value) {
    if (!setupConfigStore.canConnectMqtt.value) return
  } else if (!setupConfigStore.derivedOperatorIdentity.value) {
    return
  }

  const resolvedEndpoint = setupConfigStore.mqttEndpointValidation.value
  const endpointPort = useLocalBroker.value
    ? localBrokerPort.value
    : resolvedEndpoint.ok
      ? resolvedEndpoint.port
      : mqttConfig.value.port
  const brokerUrl = useLocalBroker.value
    ? formatMqttBrokerUrl('127.0.0.1', localBrokerPort.value)
    : resolvedEndpoint.ok
      ? resolvedEndpoint.brokerUrl
      : mqttConfig.value.brokerUrl

  const clientId = getMqttClientIdForConnection() ?? ''
  if (!clientId) return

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
      username: setupConfigStore.draft.common.mqtt.username || undefined,
      password: setupConfigStore.runtimeMqttPassword.value || undefined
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

async function retryRuleListener(): Promise<void> {
  await mqttSessionController.retryRuleListener()
}

function handleStartUdp(snapshot: ValidatedUdpSnapshot): void {
  void startUdpWithSnapshot(snapshot)
}

function handleStopUdp(): void {
  void stopUdpStream()
}

function handleConfirmAndConnect(): void {
  const udpRes = setupConfigStore.buildValidatedUdpSnapshot()
  if (udpRes.ok && (udpRuntimePhase.value !== 'streaming' ||
      !sameUdpSnapshot(cockpitVideo.activeUdpSnapshot.value, udpRes.snapshot))) {
    void startUdpWithSnapshot(udpRes.snapshot)
  }
  if (setupConfigStore.canConnectMqtt.value &&
      (mqttStatus.value === 'disconnected' || mqttStatus.value === 'error')) {
    void connectMqtt({ reason: 'wizard-confirm' })
  }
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

defineExpose({
  releaseControl,
  openSettings,
  dismissOverlay,
  isRecordingHotkey,
  handleHotkeyRecorderKeydown,
  globalHotkeys,
  recordingHotkeyAction,
  startHotkeyRecording,
  cancelHotkeyRecording,
  resetGlobalHotkeys,
  openCrosshairSettings,
  toggleHudEdit,
  videoZoom,
  setVideoZoom,
  resetZoom,
  codecOptions,
  udpDecoderBackendLabel,
  udpOutputResolutionLabel,
  udpRuntimePhase,
  udpRuntimeLabel,
  startUdpStream: handleStartUdp,
  stopUdpStream: handleStopUdp,
  handleVideoConnected,
  handleRobotChange,
  getCurrentDashboardConfig,
  handleDashboardConfigLoaded,
  handleDashboardConfigChanged,
  setCurrentDashboardConfigFilename
})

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

let isUnmounted = false
let mqttBrokerStatusCleanup: (() => void) | null = null

onMounted(async () => {
  const mountEpoch = setupConfigStore.configEpoch.value
  console.log('[Dashboard] 组件已挂载')

  // 每次启动默认打开连接向导并恢复此前保存的配置（基准测试模式下会在初始化后自动关闭）
  isSettingsVisible.value = true

  await initializeHudTemplates()
  if (isUnmounted) return

  if (window.api?.mqtt?.onLocalBrokerStatus) {
    const cleanup = window.api.mqtt.onLocalBrokerStatus(
      (data: { status: string; port: number }) => {
        if (isUnmounted) return
        console.log('[Local Broker] 状态变化:', data)
        localBrokerStatus.value = data.status as 'stopped' | 'starting' | 'running' | 'error'
        localBrokerPort.value = data.port
      }
    )
    if (isUnmounted) {
      cleanup?.()
      return
    }
    mqttBrokerStatusCleanup = cleanup
  }

  if (window.api?.mqtt?.getLocalBrokerStatus) {
    try {
      const brokerState = await window.api.mqtt.getLocalBrokerStatus()
      if (isUnmounted) return
      localBrokerStatus.value = brokerState.status as 'stopped' | 'starting' | 'running' | 'error'
      localBrokerPort.value = brokerState.port
    } catch (error) {
      console.warn('[Dashboard] 获取本地 Broker 状态失败:', error)
    }
  }

  cockpitInput.attachWindowListeners()

  try {
    if (window.api?.getRobotConfig) {
      const cfg = await window.api.getRobotConfig()
      if (isUnmounted) return
      robotConfig.value = cfg
      console.log('[Dashboard] 机器人配置加载成功:', robotConfig.value)
    }
  } catch (error) {
    console.warn('[Dashboard] 无法加载机器人配置:', error)
  }

  try {
    if (window.api?.getRobotTypes) {
      const types = await window.api.getRobotTypes()
      if (isUnmounted) return
      robotTypes.value = types
      if (
        setupConfigStore.isConfigEpochCurrent(mountEpoch) &&
        !setupConfigStore.activeRuleDraft.value.viewRobotName &&
        robotTypes.value.length > 0
      ) {
        selectedRobot.value = robotTypes.value[0]
        console.log('[Dashboard] 默认选择机器人:', selectedRobot.value)
      }
    }
  } catch (error) {
    console.warn('[Dashboard] 无法加载机器人类型:', error)
  }

  let benchmarkMode = false
  try {
    const videoInit = await cockpitVideo.initialize()
    benchmarkMode = videoInit.benchmarkMode
  } catch (error) {
    console.warn('[Dashboard] 视频初始化失败，仍保持连接向导可用:', error)
  }
  if (isUnmounted) return

  if (benchmarkMode) {
    isSettingsVisible.value = false
    return
  }

  // 仅对此前已确认且仍合法的配置保留一次启动 MQTT 自动连接尝试
  if (
    setupConfigStore.isConfigEpochCurrent(mountEpoch) &&
    setupConfigStore.shouldAutoConnectMqttOnStartup.value &&
    window.api?.mqtt &&
    !mqttAutoConnectAttempted &&
    mqttStatus.value === 'disconnected'
  ) {
    mqttAutoConnectAttempted = true
    void connectMqtt({ auto: true })
  }
})

onUnmounted(() => {
  isUnmounted = true
  cockpitInput.dispose()
  console.log('[Dashboard] 组件卸载中...')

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

    <!-- 二、连接配置向导弹窗（P 键） -->
    <SetupWizardDialog
      ref="setupWizardRef"
      :visible="isSettingsVisible"
      :initial-step="wizardStep"
      :codec-options="codecOptions"
      :udp-decoder-backend-label="udpDecoderBackendLabel"
      :udp-output-resolution-label="udpOutputResolutionLabel"
      :udp-runtime-phase="udpRuntimePhase"
      :udp-runtime-label="udpRuntimeLabel"
      :udp-last-error="udpLastError"
      :active-udp-snapshot="cockpitVideo.activeUdpSnapshot.value"
      :mqtt-active-client-id="mqttActiveClientId"
      :toggle-wizard-key-label="viewportHotkeyLabels.toggleSettings"
      @close="isSettingsVisible = false"
      @open-custom-settings="emit('open-custom-settings')"
      @connect-mqtt="connectMqtt()"
      @disconnect-mqtt="disconnectMqtt"
      @retry-rule-listener="retryRuleListener"
      @start-udp="handleStartUdp"
      @stop-udp="handleStopUdp"
      @confirm-and-connect="handleConfirmAndConnect"
      @robot-change="handleRobotChange"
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
        :disabled="!connectionStore.sessionReady || mqttTeardownInProgress || isMouseCaptured"
        @click="armControl"
      >
        {{ isMouseCaptured ? '键鼠控制已启用' : '启用键鼠控制' }}
      </button>
      <span>{{
        isMouseCaptured
          ? 'Esc 自定义设置 / 按住 Backspace 临时释放'
          : !connectionStore.connected
            ? '请先建立 MQTT 连接'
            : connectionStore.ruleListenerStatus === 'error'
              ? '规则监听失败，请在连接向导第 3 步重试'
              : connectionStore.sessionReady
                ? '返回视野后需手动启用'
                : '等待规则监听就绪'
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
