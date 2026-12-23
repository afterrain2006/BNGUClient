<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import type { WizardStepKey } from '@core/rules/configSchema'
import { competitionRuleManager } from '@/app/competitionRules'
import { mqttSessionController } from '@/app/mqttSessionLifecycle'
import {
  WIZARD_STEPS,
  setupConfigStore,
  type SetupConfigStore
} from '@/app/setupConfigStore'
import { sameUdpSnapshot, type UdpRuntimePhase, type ValidatedUdpSnapshot } from '@/communication/udp/udpEndpoint'
import type { UdpCodecOption } from '@/ui/cockpit/useCockpitVideo'
import RuleConfigSchemaRenderer from '@/ui/setup/RuleConfigSchemaRenderer.vue'
import { useDashboardStore } from '@/state'
import { useConnectionStore } from '@/state/telemetry/connectionStore'

const props = withDefaults(
  defineProps<{
    visible: boolean
    initialStep?: WizardStepKey
    setupStore?: SetupConfigStore
    ruleManager?: typeof competitionRuleManager
    codecOptions: UdpCodecOption[]
    udpDecoderBackendLabel: string
    udpOutputResolutionLabel: string
    udpRuntimePhase: UdpRuntimePhase
    udpRuntimeLabel: string
    udpLastError: string
    activeUdpSnapshot?: ValidatedUdpSnapshot | null
    mqttActiveClientId: string | null
    toggleWizardKeyLabel?: string
  }>(),
  {
    initialStep: 'rule',
    toggleWizardKeyLabel: 'P'
  }
)

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'open-custom-settings'): void
  (e: 'connect-mqtt'): void
  (e: 'disconnect-mqtt'): void
  (e: 'retry-rule-listener'): void
  (e: 'start-udp', snapshot: ValidatedUdpSnapshot): void
  (e: 'stop-udp'): void
  (e: 'confirm-and-connect'): void
  (e: 'robot-change', robotName: string): void
}>()

const setup = props.setupStore ?? setupConfigStore
const ruleManager = props.ruleManager ?? competitionRuleManager
const store = useDashboardStore()
const connectionStore = useConnectionStore()

const { mqttStatus, udpStats } = storeToRefs(store)

const activeStep = ref<WizardStepKey>(props.initialStep)
const actionFeedback = ref<{ type: 'ok' | 'error' | 'info'; message: string } | null>(null)
const diagnosticText = ref('')
const copyFeedback = ref('')
const sentSinceLaunch = ref<number | null>(null)

// This counter belongs to the desktop backend and spans reconnects. Never
// interpret a missing snapshot as zero or as an acknowledgement from a robot.
watch(() => props.visible, (visible, _, onCleanup) => {
  diagnosticText.value = ''
  actionFeedback.value = null
  sentSinceLaunch.value = null
  if (!visible || !globalThis.window?.api?.mqtt?.getStats) return
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  async function refresh(): Promise<void> {
    try {
      const stats = await window.api.mqtt.getStats()
      if (!stopped) sentSinceLaunch.value = Number.isSafeInteger(stats?.messagesSent) ? stats.messagesSent : null
    } catch {
      if (!stopped) sentSinceLaunch.value = null
    }
    if (!stopped) timer = setTimeout(refresh, 1000)
  }
  onCleanup(() => { stopped = true; clearTimeout(timer) })
  void refresh()
}, { immediate: true })

watch(
  () => props.initialStep,
  step => {
    if (step) activeStep.value = step
  }
)

const registeredRules = computed(() => ruleManager.registeredRules.value)
const activeRule = computed(() => setup.activeRule.value)
const stepStates = computed(() => setup.stepStates.value)
const activeStepIndex = computed(() => WIZARD_STEPS.findIndex(s => s.key === activeStep.value))

const mqttRuleSwitchNotice = computed(() => mqttSessionController.state.switchNotice)
const mqttLastError = computed(() => mqttSessionController.state.lastError)
const mqttRuleListenerStatus = computed(() => mqttSessionController.state.ruleListenerStatus)
const mqttRuleListenerError = computed(() => mqttSessionController.state.ruleListenerError)
const mqttTeardownInProgress = computed(() => mqttSessionController.state.teardownInProgress)
const mqttNeedsManualReconnect = computed(() => mqttSessionController.state.needsManualReconnect)

const mqttTransportLabel = computed(() => {
  switch (mqttStatus.value) {
    case 'connected':
      return '已连接'
    case 'connecting':
      return '连接中...'
    case 'reconnecting':
      return '自动重连中...'
    case 'error':
      return '连接错误'
    default:
      return '未连接'
  }
})

const ruleListenerLabel = computed(() => {
  switch (mqttRuleListenerStatus.value) {
    case 'ready':
      return '已就绪'
    case 'registering':
      return '注册中...'
    case 'error':
      return '注册失败（未就绪）'
    default:
      return '未启动'
  }
})

const savedStatusLabel = computed(() => {
  const savedRule = ruleManager.getRule(setup.savedConfig.activeRuleId)?.label ?? setup.savedConfig.activeRuleId
  if (setup.loadSource.value === 'fresh') return '尚未保存'
  if (setup.savedConfig.confirmed) {
    return `已确认合法配置（${savedRule}）`
  }
  if (setup.loadSource.value === 'migrated') {
    return `已迁移旧配置（${savedRule} · 待确认）`
  }
  if (setup.loadSource.value === 'recovered') {
    return `已安全恢复（${savedRule} · 待确认）`
  }
  return `已保存待确认（${savedRule}）`
})

const draftStatusLabel = computed(() => {
  if (setup.hasUnsavedChanges.value) {
    return '待确认草稿（有未保存修改）'
  }
  if (setup.isConfirmedForCurrentDraft.value) {
    return '草稿与已确认配置一致'
  }
  return setup.loadSource.value === 'fresh' ? '默认配置（待确认）' : '当前配置待确认'
})

const mqttEndpointValid = computed(() => setup.mqttEndpointValidation.value.ok)
const mqttEndpointError = computed(() =>
  setup.mqttEndpointValidation.value.ok
    ? mqttLastError.value
    : setup.mqttEndpointValidation.value.error
)
const mqttHostError = computed(() =>
  setup.mqttHostValidation.value.ok ? '' : setup.mqttHostValidation.value.error
)
const mqttPortError = computed(() =>
  setup.mqttPortValidation.value.ok ? '' : setup.mqttPortValidation.value.error
)
const canClickMqttConnect = computed(
  () => setup.canConnectMqtt.value && !mqttTeardownInProgress.value
)

const udpDraftChanged = computed(() => {
  const active = props.activeUdpSnapshot
  const draft = setup.udpValidation.value
  if (!active) return false
  if (!draft.ok) return true
  return !sameUdpSnapshot(active, draft.snapshot)
})

async function copyDiagnostics(): Promise<void> {
  const now = Date.now()
  const age = (timestamp: number) =>
    timestamp > 0 ? `${Math.max(0, (now - timestamp) / 1000).toFixed(1)} 秒前` : '暂无'
  const endpoint = setup.mqttEndpointValidation.value
  const active = props.activeUdpSnapshot
  const udp = udpStats.value
  const identity = setup.derivedOperatorIdentity.value
  const draft = setup.udpValidation.value
  // Keep a fixed allow-list. Never copy credentials, raw payloads or backend error text.
  diagnosticText.value = [
    `BNGUClient · ${new Date(now).toLocaleString()} · ${activeRule.value.label}`,
    `操控位置 ${identity?.displayLabel ?? '未选'} · 查看 ${setup.activeRuleDraft.value.viewRobotName || '未选'} · 当前连接 ID ${props.mqttActiveClientId ?? '无'}`,
    `MQTT 配置 ${endpoint.ok ? endpoint.brokerUrl : '无效'} · ${mqttTransportLabel.value} · 规则监听${ruleListenerLabel.value}`,
    `本次连接接收 ${connectionStore.messagesReceived} 条 · 最后消息 ${age(connectionStore.lastMessageTime)} · 程序启动后累计提交 ${sentSinceLaunch.value ?? '未知'} 条`,
    `UDP 草稿端口 ${draft.ok ? draft.snapshot.port : '无效'} · 运行端口 ${active?.port ?? '无'} · 实际来源过滤 ${active ? active.sourceHost || '不限' : '无'}`,
    `${props.udpRuntimeLabel} · ${props.udpDecoderBackendLabel} · ${props.udpOutputResolutionLabel} · 最后输出 ${age(udp.lastFrameTime)}`,
    `已收 ${udp.totalBytes ?? 0} 字节 · 已输出 ${udp.receivedFrames} 帧 · 丢弃 ${udp.droppedFrames ?? 0} · 错误 ${udp.errors ?? 0}`
  ].join('\n')
  copyFeedback.value = ''
  try {
    await navigator.clipboard.writeText(diagnosticText.value)
    copyFeedback.value = '排障摘要已复制，可再次点击刷新。'
  } catch {
    copyFeedback.value = '请选中下方摘要，按 Ctrl+C 复制。'
  }
}

function goToStep(step: WizardStepKey): void {
  activeStep.value = step
  actionFeedback.value = null
}

function goPrevStep(): void {
  const idx = activeStepIndex.value
  if (idx > 0) {
    goToStep(WIZARD_STEPS[idx - 1].key)
  }
}

function goNextStep(): void {
  const idx = activeStepIndex.value
  if (idx >= 0 && idx < WIZARD_STEPS.length - 1) {
    goToStep(WIZARD_STEPS[idx + 1].key)
  }
}

function handleSelectRule(ruleId: string): void {
  setup.selectRule(ruleId)
  const viewRobot = setup.activeRuleDraft.value.viewRobotName
  if (viewRobot) {
    emit('robot-change', viewRobot)
  }
  actionFeedback.value = {
    type: 'info',
    message: `已切换至 ${setup.activeRule.value.label}。公共 MQTT 地址、UDP 参数与显示偏好已保留，仅需核对本赛季身份与 MQTT 连接状态。`
  }
}

function handleRuleFieldUpdate(payload: { key: string; value: unknown }): void {
  setup.updateRuleField(payload.key, payload.value)
  if (payload.key === 'viewRobotName' && typeof payload.value === 'string' && payload.value) {
    emit('robot-change', payload.value)
  }
}

function handleMqttHostInput(event: Event): void {
  const val = (event.target as HTMLInputElement).value
  setup.updateMqttHost(val)
  mqttSessionController.markEndpointChanged('ip')
}

function handleMqttPortInput(event: Event): void {
  const raw = (event.target as HTMLInputElement).value
  setup.updateMqttPort(raw === '' ? '' : Number(raw))
  mqttSessionController.markEndpointChanged('port')
}

function handleMqttBrokerUrlInput(event: Event): void {
  const val = (event.target as HTMLInputElement).value
  setup.updateMqttBrokerUrl(val)
  mqttSessionController.markEndpointChanged('brokerUrl')
}

function handleMqttUsernameInput(event: Event): void {
  setup.updateMqttUsername((event.target as HTMLInputElement).value)
  mqttSessionController.markEndpointChanged('username')
}

function handleRequestMqttConnect(): void {
  if (!canClickMqttConnect.value) return
  emit('connect-mqtt')
}

function handleUdpPortInput(event: Event): void {
  const raw = (event.target as HTMLInputElement).value
  setup.updateUdpDraft({ port: raw === '' ? '' : Number(raw) })
}

function handleUdpSourceHostInput(event: Event): void {
  setup.updateUdpDraft({ sourceHost: (event.target as HTMLInputElement).value })
}

function handleUdpCodecChange(event: Event): void {
  setup.updateUdpDraft({ codec: (event.target as HTMLSelectElement).value as 'auto' | 'mjpeg' | 'h265' })
}

function handleUdpRendererChange(event: Event): void {
  setup.updateUdpDraft({ renderer: (event.target as HTMLSelectElement).value as 'auto' | 'native' | 'mjpeg' })
}

function handleUdpBufferChange(event: Event): void {
  setup.updateUdpDraft({ bufferSize: Number((event.target as HTMLSelectElement).value) })
}

function handleStartUdpTest(): void {
  const res = setup.buildValidatedUdpSnapshot()
  if (!res.ok) {
    actionFeedback.value = { type: 'error', message: res.error }
    return
  }
  actionFeedback.value = null
  emit('start-udp', res.snapshot)
}

function handleSaveOffline(): void {
  const res = setup.saveDraftOffline()
  if (!res.ok) {
    actionFeedback.value = { type: 'error', message: `无法保存：${res.error}` }
    return
  }
  actionFeedback.value = {
    type: 'ok',
    message: '当前合法参数已离线保存至本地（不会强制发起连接，密码未写入磁盘）。'
  }
}

function handleConfirmOnly(): void {
  const res = setup.confirmConfig()
  if (!res.ok) {
    actionFeedback.value = { type: 'error', message: res.error }
    return
  }
  actionFeedback.value = {
    type: 'ok',
    message: '配置已确认并保存。下次启动将恢复该配置并执行一次 MQTT 自动连接尝试。'
  }
}

function handleConfirmAndConnect(): void {
  const res = setup.confirmConfig()
  if (!res.ok) {
    actionFeedback.value = { type: 'error', message: res.error }
    return
  }
  actionFeedback.value = {
    type: 'ok',
    message: '配置已保存。请分别核对上方的 MQTT、规则监听和 UDP 运行状态。'
  }
  emit('confirm-and-connect')
}

defineExpose({
  activeStep,
  goToStep,
  mqttEndpointValid,
  mqttEndpointValidation: setup.mqttEndpointValidation,
  mqttHostError,
  mqttPortError,
  requestMqttConnection: handleRequestMqttConnect,
  startUdpTest: handleStartUdpTest,
  saveOffline: handleSaveOffline,
  confirmAndConnect: handleConfirmAndConnect,
  copyDiagnostics,
  diagnosticText
})
</script>

<template>
  <Transition name="modal-fade">
    <div v-if="visible" class="modal-backdrop" @click="emit('close')">
      <div class="modal-content wizard-modal" @click.stop>
        <header class="wizard-header">
          <div class="wizard-title-block">
            <h3>连接配置向导</h3>
            <p class="wizard-subtitle">
            可直接选择步骤。第 3 步检查状态消息，第 4 步测试图传，第 5 步复制排障摘要。
            </p>
          </div>
          <div class="wizard-header-actions">
            <button
              type="button"
              class="modal-button-secondary header-switch-btn"
              @click="emit('open-custom-settings')"
            >
              自定义设置 <kbd>Esc</kbd>
            </button>
            <button type="button" class="modal-close-btn" title="关闭向导" @click="emit('close')">
              ×
            </button>
          </div>
        </header>

        <!-- 三态分离状态栏：已保存配置 / 待确认草稿 / 当前运行状态 -->
        <div class="wizard-state-strip">
          <div class="state-pill saved" :class="{ confirmed: setup.savedConfig.confirmed }">
            <span class="pill-tag">已保存配置</span>
            <strong>{{ savedStatusLabel }}</strong>
          </div>
          <div class="state-pill draft" :class="{ dirty: setup.hasUnsavedChanges.value }">
            <span class="pill-tag">草稿状态</span>
            <strong>{{ draftStatusLabel }}</strong>
          </div>
          <div class="state-pill runtime">
            <span class="pill-tag">运行状态</span>
            <strong>
              MQTT {{ mqttTransportLabel }} · 监听 {{ ruleListenerLabel }} · UDP {{ udpRuntimeLabel }}
            </strong>
          </div>
        </div>

        <!-- 迁移与损坏恢复反馈 -->
        <div v-if="setup.recoveryNotices.value.length > 0" class="recovery-notice-list">
          <div
            v-for="(notice, idx) in setup.recoveryNotices.value"
            :key="`${notice.code}-${idx}`"
            class="recovery-notice"
            :class="notice.severity"
          >
            <span>{{ notice.message }}</span>
            <button
              type="button"
              class="notice-dismiss"
              aria-label="关闭提示"
              @click="setup.dismissRecoveryNotice(idx)"
            >
              ×
            </button>
          </div>
        </div>

        <!-- 固定顺序的 5 步导航（允许自由点击任意步骤） -->
        <nav class="wizard-stepper" aria-label="配置向导步骤">
          <button
            v-for="step in WIZARD_STEPS"
            :key="step.key"
            type="button"
            class="step-item"
            :class="{
              active: activeStep === step.key,
              valid: stepStates[step.key].valid,
              dirty: stepStates[step.key].dirty,
              missing: stepStates[step.key].missingPreconditions.length > 0
            }"
            :data-step-key="step.key"
            @click="goToStep(step.key)"
          >
            <span class="step-index">{{ step.index }}</span>
            <span class="step-text">
              <strong>{{ step.title }}</strong>
              <small>{{ stepStates[step.key].summary }}</small>
            </span>
          </button>
        </nav>

        <!-- 步骤正文 -->
        <div class="wizard-body">
          <!-- 步骤 1：比赛规则 -->
          <section v-show="activeStep === 'rule'" class="wizard-panel" data-panel="rule">
            <h4 class="panel-heading">1. 选择比赛规则</h4>
            <p class="panel-desc">
              不同赛季的协议字段、机器人编号与可用岗位相互独立。切换规则会保留公共 MQTT 端点、UDP 参数与显示偏好，仅重新验证当前赛季的身份与 MQTT 连接。
            </p>
            <div class="rule-card-grid">
              <button
                v-for="rule in registeredRules"
                :key="rule.id"
                type="button"
                class="rule-select-card"
                :class="{ active: setup.draft.activeRuleId === rule.id }"
                :data-rule-choice="rule.id"
                @click="handleSelectRule(rule.id)"
              >
                <div class="rule-card-top">
                  <strong>{{ rule.label }}</strong>
                  <span v-if="setup.draft.activeRuleId === rule.id" class="rule-chip active">
                    当前使用
                  </span>
                  <span v-else class="rule-chip">{{ rule.id }}</span>
                </div>
                <small>
                  已保存岗位：{{
                    setup.draft.byRule[rule.id]?.confirmedPosition?.displayLabel ?? '尚未选择操控岗位'
                  }}
                </small>
                <small>
                  可用连接岗位：{{ rule.operatorRoleSlots.filter(s => s.connectable).length }} 个 ·
                  订阅主题：{{ rule.defaultMqttConfig.topics.length }} 条
                </small>
              </button>
            </div>
            <div v-if="mqttRuleSwitchNotice" class="callout warning">
              {{ mqttRuleSwitchNotice }}
            </div>
          </section>

          <!-- 步骤 2：操控位置与机器人身份（声明式渲染器） -->
          <section v-show="activeStep === 'identity'" class="wizard-panel" data-panel="identity">
            <h4 class="panel-heading">2. 操控位置与机器人身份（{{ activeRule.label }}）</h4>
            <RuleConfigSchemaRenderer
              :schema="activeRule.configSchema"
              :model-value="setup.activeRuleSchemaValues.value"
              section="wizard"
              wizard-step="identity"
              @update:field="handleRuleFieldUpdate"
            />
          </section>

          <!-- 步骤 3：MQTT 数据通信 -->
          <section v-show="activeStep === 'mqtt'" class="wizard-panel" data-panel="mqtt">
            <h4 class="panel-heading">3. MQTT 数据通信</h4>
            <p class="panel-desc">
              可提前填写并离线保存服务器地址。仅支持后端明文 TCP <code>mqtt://</code> 协议；发起连接需要有效的操控身份与合法端点。
            </p>

            <div
              v-if="setup.mqttConnectMissingPreconditions.value.length > 0"
              class="callout warning"
            >
              <strong>当前暂不可发起 MQTT 连接，缺少以下前置条件：</strong>
              <ul>
                <li v-for="item in setup.mqttConnectMissingPreconditions.value" :key="item">
                  {{ item }}
                </li>
              </ul>
              <button
                v-if="!setup.derivedOperatorIdentity.value"
                type="button"
                class="inline-jump-btn"
                @click="goToStep('identity')"
              >
                前往步骤 2 选择操控身份
              </button>
            </div>

            <div class="form-grid-2">
              <div class="form-item">
                <label for="wizard-mqtt-host">MQTT 主机 / IP</label>
                <input
                  id="wizard-mqtt-host"
                  type="text"
                  :value="setup.draft.common.mqtt.host"
                  placeholder="127.0.0.1"
                  @input="handleMqttHostInput"
                />
                <span v-if="mqttHostError" class="field-error">{{ mqttHostError }}</span>
              </div>

              <div class="form-item">
                <label for="wizard-mqtt-port">MQTT 端口</label>
                <input
                  id="wizard-mqtt-port"
                  type="number"
                  min="1"
                  max="65535"
                  :value="setup.draft.common.mqtt.port"
                  placeholder="3333"
                  @input="handleMqttPortInput"
                />
                <span v-if="mqttPortError" class="field-error">{{ mqttPortError }}</span>
              </div>
            </div>

            <div class="form-item">
              <label for="wizard-mqtt-broker">服务器地址（mqtt://）</label>
              <div class="input-action-row">
                <input
                  id="wizard-mqtt-broker"
                  type="text"
                  :value="setup.draft.common.mqtt.brokerUrl"
                  placeholder="mqtt://127.0.0.1:3333"
                  @input="handleMqttBrokerUrlInput"
                />
                <button
                  v-if="mqttStatus === 'disconnected' || mqttStatus === 'error'"
                  type="button"
                  class="btn-primary-sm"
                  :disabled="!canClickMqttConnect"
                  @click="handleRequestMqttConnect"
                >
                  {{ mqttTeardownInProgress ? '旧连接退出中...' : '连接 MQTT' }}
                </button>
                <button
                  v-else
                  type="button"
                  class="btn-danger-sm"
                  :disabled="mqttTeardownInProgress"
                  @click="emit('disconnect-mqtt')"
                >
                  断开 MQTT
                </button>
              </div>
              <span v-if="mqttEndpointError" class="field-error">{{ mqttEndpointError }}</span>
              <span v-else-if="mqttNeedsManualReconnect" class="field-warning">
                端点、规则或操控身份已变更，请手动点击「连接 MQTT」。
              </span>
            </div>

            <div class="form-grid-2">
              <div class="form-item">
                <label for="wizard-mqtt-clientid">派生 Client ID（只读）</label>
                <input
                  id="wizard-mqtt-clientid"
                  type="text"
                  readonly
                  :value="setup.derivedOperatorIdentity.value?.clientId ?? '未选择操控身份'"
                />
                <small class="field-hint">
                  当前连接会话 ID：{{ mqttActiveClientId ?? '未连接' }}
                </small>
              </div>
              <div class="form-item">
                <label for="wizard-mqtt-username">用户名（可选）</label>
                <input
                  id="wizard-mqtt-username"
                  type="text"
                  :value="setup.draft.common.mqtt.username"
                  placeholder="无需认证留空"
                  @input="handleMqttUsernameInput"
                />
              </div>
            </div>

            <div class="form-item">
              <label for="wizard-mqtt-password">密码（仅保存在内存中，更改地址、端口或用户名后需重新输入）</label>
              <input
                id="wizard-mqtt-password"
                v-model="setup.runtimeMqttPassword.value"
                @input="mqttSessionController.markEndpointChanged('password')"
                type="password"
                autocomplete="off"
                placeholder="无需认证留空"
              />
            </div>

            <!-- MQTT 传输与规则监听分离状态卡片 -->
            <div class="runtime-status-card">
              <div class="status-row">
                <span class="status-label">MQTT 传输：</span>
                <span class="badge" :class="mqttStatus">{{ mqttTransportLabel }}</span>
              </div>
              <div class="status-row">
                <span class="status-label">规则监听：</span>
                <span class="badge" :class="mqttRuleListenerStatus">{{ ruleListenerLabel }}</span>
                <button
                  v-if="mqttStatus === 'connected' && mqttRuleListenerStatus === 'error'"
                  type="button"
                  class="btn-primary-sm"
                  :disabled="mqttTeardownInProgress"
                  @click="emit('retry-rule-listener')"
                >
                  重试规则监听
                </button>
              </div>
              <p
                v-if="mqttStatus === 'connected' && mqttRuleListenerStatus === 'error'"
                class="field-error"
              >
                MQTT 传输已连接，但规则监听注册失败（{{ mqttRuleListenerError || '未知错误' }}）。可点击「重试规则监听」或断开重连；已保存配置不会被清除。
              </p>
              <div v-if="mqttStatus === 'connected'" class="mini-stats">
                <span title="本机已提交给 MQTT 发送队列的累计数量，无法证明接收端已处理">启动后累计提交 {{ sentSinceLaunch ?? '—' }} 条</span>
                <span>本次连接已接收 {{ connectionStore.messagesReceived }} 条</span>
                <span v-if="connectionStore.lastMessageTime > 0">
                  最后消息 {{ new Date(connectionStore.lastMessageTime).toLocaleTimeString() }}
                </span>
              </div>
            </div>
          </section>

          <!-- 步骤 4：UDP 视频图传（独立配置、保存、启动与测试） -->
          <section v-show="activeStep === 'udp'" class="wizard-panel" data-panel="udp">
            <h4 class="panel-heading">4. UDP 视频图传</h4>
            <p class="panel-desc">
              UDP 图传完全独立于比赛规则与 MQTT 连接，可随时编辑、离线保存、启动监听与测试画面。来源 IP 过滤不再随 MQTT 主机自动覆写。
            </p>

            <div class="form-grid-2">
              <div class="form-item">
                <label for="wizard-udp-port">UDP 监听端口</label>
                <input
                  id="wizard-udp-port"
                  type="number"
                  min="1"
                  max="65535"
                  :value="setup.draft.common.udp.port"
                  placeholder="3334"
                  @input="handleUdpPortInput"
                />
              </div>

              <div class="form-item">
                <label for="wizard-udp-source-host">来源 IP 过滤（可选，独立于 MQTT）</label>
                <input
                  id="wizard-udp-source-host"
                  type="text"
                  :value="setup.draft.common.udp.sourceHost"
                  placeholder="留空接收任意来源（推荐本机/多网卡调试）"
                  @input="handleUdpSourceHostInput"
                />
              </div>
            </div>

            <div class="form-grid-3">
              <div class="form-item">
                <label for="wizard-udp-codec">编码类型</label>
                <select
                  id="wizard-udp-codec"
                  :value="setup.draft.common.udp.codec"
                  @change="handleUdpCodecChange"
                >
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

              <div class="form-item">
                <label for="wizard-udp-renderer">画面显示方式</label>
                <select
                  id="wizard-udp-renderer"
                  :value="setup.draft.common.udp.renderer"
                  @change="handleUdpRendererChange"
                >
                  <option value="auto">自动（GPU 优先，FFmpeg 备用）</option>
                  <option value="native">原生硬解（Windows）</option>
                  <option value="mjpeg">兼容显示（FFmpeg / MJPEG）</option>
                </select>
              </div>

              <div class="form-item">
                <label for="wizard-udp-buffer">缓冲区大小</label>
                <select
                  id="wizard-udp-buffer"
                  :value="setup.draft.common.udp.bufferSize"
                  @change="handleUdpBufferChange"
                >
                  <option :value="65536">64 KB</option>
                  <option :value="262144">256 KB</option>
                  <option :value="1048576">1 MB</option>
                  <option :value="2097152">2 MB</option>
                  <option :value="4194304">4 MB</option>
                  <option :value="8388608">8 MB</option>
                </select>
              </div>
            </div>

            <p v-if="!setup.udpValidation.value.ok" class="field-error">
              {{ setup.udpValidation.value.error }}
            </p>

            <div class="udp-test-actions">
              <button
                type="button"
                class="btn-primary-sm"
                :disabled="!setup.canStartUdp.value || udpRuntimePhase === 'starting'"
                @click="handleStartUdpTest"
              >
                启动 / 测试 UDP 图传
              </button>
              <button
                v-if="udpRuntimePhase !== 'idle'"
                type="button"
                class="btn-danger-sm"
                @click="emit('stop-udp')"
              >
                停止 UDP
              </button>
            </div>

            <!-- UDP 运行阶段状态卡 -->
            <div class="runtime-status-card">
              <div class="status-row">
                <span class="status-label">UDP 运行阶段：</span>
                <span class="badge" :class="`udp-${udpRuntimePhase}`">{{ udpRuntimeLabel }}</span>
              </div>
              <p v-if="udpRuntimePhase === 'error' && udpLastError" class="field-error">
                {{ udpLastError }}
              </p>
              <p v-if="activeUdpSnapshot && udpDraftChanged" class="field-warning">
                当前仍在监听 {{ activeUdpSnapshot.port }}，请点击「启动 / 测试 UDP 图传」应用新参数。
              </p>
              <div class="mini-stats">
                <span>收包 {{ ((udpStats.totalBytes ?? 0) / 1024 / 1024).toFixed(2) }} MB</span>
                <span>帧率 {{ udpStats.fps }} FPS</span>
                <span>已输出 {{ udpStats.receivedFrames }} 帧</span>
                <span>解码 {{ udpDecoderBackendLabel }}</span>
                <span>分辨率 {{ udpOutputResolutionLabel }}</span>
              </div>
            </div>
          </section>

          <!-- 步骤 5：配置确认与连接状态 -->
          <section v-show="activeStep === 'confirm'" class="wizard-panel" data-panel="confirm">
            <h4 class="panel-heading">5. 配置确认与连接状态</h4>

            <div v-if="stepStates.confirm.missingPreconditions.length > 0" class="callout warning">
              <strong>完成全部确认前仍缺少：</strong>
              <ul>
                <li v-for="item in stepStates.confirm.missingPreconditions" :key="item">
                  {{ item }}
                </li>
              </ul>
            </div>

            <div class="summary-grid">
              <div class="summary-card">
                <h5>配置摘要（草稿 vs 已保存）</h5>
                <dl>
                  <div>
                    <dt>比赛规则</dt>
                    <dd>{{ activeRule.label }}</dd>
                  </div>
                  <div>
                    <dt>操控身份 / Client ID</dt>
                    <dd>
                      {{
                        setup.derivedOperatorIdentity.value
                          ? `${setup.derivedOperatorIdentity.value.displayLabel} (ID ${setup.derivedOperatorIdentity.value.clientId})`
                          : '尚未选择有效岗位'
                      }}
                    </dd>
                  </div>
                  <div>
                    <dt>查看机器人</dt>
                    <dd>{{ setup.activeRuleDraft.value.viewRobotName || '未指定' }}</dd>
                  </div>
                  <div>
                    <dt>MQTT 端点</dt>
                    <dd>
                      {{
                        setup.mqttEndpointValidation.value.ok
                          ? setup.mqttEndpointValidation.value.brokerUrl
                          : setup.mqttEndpointValidation.value.error
                      }}
                    </dd>
                  </div>
                  <div>
                    <dt>UDP 快照</dt>
                    <dd>
                      {{
                        setup.udpValidation.value.ok
                          ? `${setup.udpValidation.value.snapshot.host}:${setup.udpValidation.value.snapshot.port} · ${setup.udpValidation.value.snapshot.codec} / ${setup.udpValidation.value.snapshot.renderer}${setup.udpValidation.value.snapshot.sourceHost ? ` · 过滤 ${setup.udpValidation.value.snapshot.sourceHost}` : ''}`
                          : setup.udpValidation.value.error
                      }}
                    </dd>
                  </div>
                  <div>
                    <dt>配置状态</dt>
                    <dd>{{ savedStatusLabel }} · {{ draftStatusLabel }}</dd>
                  </div>
                </dl>
              </div>

              <div class="summary-card">
                <h5>当前运行状态</h5>
                <dl>
                  <div>
                    <dt>MQTT 传输</dt>
                    <dd>{{ mqttTransportLabel }}（当前会话 ID：{{ mqttActiveClientId ?? '—' }}）</dd>
                  </div>
                  <div>
                    <dt>规则监听</dt>
                    <dd>{{ ruleListenerLabel }}</dd>
                  </div>
                  <div>
                    <dt>UDP 图传</dt>
                    <dd>{{ udpRuntimeLabel }}（{{ udpOutputResolutionLabel }}）<span v-if="activeUdpSnapshot"> · 端口 {{ activeUdpSnapshot.port }}</span></dd>
                  </div>
                </dl>
                <div class="summary-quick-actions">
                  <button type="button" class="modal-button-secondary copy-diagnostics" @click="copyDiagnostics">
                    复制排障摘要
                  </button>
                  <button
                    v-if="mqttStatus === 'connected' && mqttRuleListenerStatus === 'error'"
                    type="button"
                    class="btn-primary-sm"
                    @click="emit('retry-rule-listener')"
                  >
                    重试规则监听
                  </button>
                  <button
                    type="button"
                    class="modal-button-secondary"
                    :disabled="!setup.canConfirmConfig.value"
                    @click="handleConfirmOnly"
                  >
                    仅确认并保存
                  </button>
                  <button
                    type="button"
                    class="modal-button-primary"
                    :disabled="!setup.canConfirmConfig.value || mqttTeardownInProgress"
                    @click="handleConfirmAndConnect"
                  >
                    确认并应用连接
                  </button>
                </div>
              </div>
            </div>
            <p v-if="mqttStatus === 'error' && mqttLastError" class="field-error">{{ mqttLastError }}</p>
            <p v-if="udpRuntimePhase === 'error' && udpLastError" class="field-error">{{ udpLastError }}</p>
            <div v-if="diagnosticText" class="diagnostic-result">
              <p role="status">{{ copyFeedback }} 包含地址及编号，不含账号、密码或报文内容。</p>
              <textarea :value="diagnosticText" rows="8" readonly aria-label="排障摘要" @focus="($event.target as HTMLTextAreaElement).select()" />
            </div>
          </section>

          <div
            v-if="actionFeedback"
            class="callout"
            :class="actionFeedback.type"
            role="status"
          >
            {{ actionFeedback.message }}
          </div>
        </div>

        <!-- 底部导航与操作栏 -->
        <footer class="wizard-footer">
          <div class="footer-left">
            <span class="hotkey-tip">
              按 <kbd>{{ toggleWizardKeyLabel }}</kbd> 开关连接向导 · 按 <kbd>Esc</kbd> 关闭
            </span>
          </div>
          <div class="footer-actions">
            <button
              v-if="activeStepIndex > 0"
              type="button"
              class="modal-button-secondary"
              @click="goPrevStep"
            >
              上一步
            </button>
            <button
              type="button"
              class="modal-button-secondary"
              :disabled="!setup.canSaveOffline.value"
              @click="handleSaveOffline"
            >
              离线保存
            </button>
            <button
              v-if="activeStepIndex < WIZARD_STEPS.length - 1"
              type="button"
              class="modal-button-primary"
              @click="goNextStep"
            >
              下一步
            </button>
            <button
              v-else
              type="button"
              class="modal-button-primary"
              :disabled="!setup.canConfirmConfig.value || mqttTeardownInProgress"
              @click="handleConfirmAndConnect"
            >
              确认并应用连接
            </button>
            <button type="button" class="modal-button-secondary" @click="emit('close')">
              进入驾驶舱
            </button>
          </div>
        </footer>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.wizard-modal {
  width: min(920px, 95vw) !important;
  max-height: 88vh;
  display: flex;
  flex-direction: column;
  background-color: rgba(18, 24, 34, 0.94);
  backdrop-filter: blur(24px);
  border: 1px solid rgba(148, 184, 200, 0.22);
  border-radius: 14px;
  color: #e2edf2;
  overflow: hidden;
}

.wizard-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 18px 24px 14px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}

.wizard-title-block h3 {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
  color: #fff;
}

.wizard-subtitle {
  margin: 4px 0 0;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.56);
}

.wizard-header-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.header-switch-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  padding: 6px 12px;
}

.wizard-state-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  padding: 10px 24px;
  background: rgba(0, 0, 0, 0.26);
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}

.state-pill {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 7px 10px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.08);
  font-size: 11px;
}

.state-pill.saved.confirmed {
  border-color: rgba(52, 211, 153, 0.4);
  background: rgba(16, 185, 129, 0.1);
}

.state-pill.draft.dirty {
  border-color: rgba(251, 191, 36, 0.45);
  background: rgba(245, 158, 11, 0.1);
}

.pill-tag {
  color: rgba(255, 255, 255, 0.52);
  font-size: 10px;
}

.state-pill strong {
  color: #f1f5f9;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.recovery-notice-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 24px 0;
}

.recovery-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 12px;
}

.recovery-notice.info {
  background: rgba(59, 130, 246, 0.14);
  border: 1px solid rgba(59, 130, 246, 0.35);
  color: #bfdbfe;
}

.recovery-notice.warning {
  background: rgba(245, 158, 11, 0.14);
  border: 1px solid rgba(245, 158, 11, 0.35);
  color: #fde68a;
}

.recovery-notice.error {
  background: rgba(239, 68, 68, 0.14);
  border: 1px solid rgba(239, 68, 68, 0.35);
  color: #fecaca;
}

.notice-dismiss {
  background: none;
  border: none;
  color: inherit;
  font-size: 15px;
  cursor: pointer;
}

.wizard-stepper {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 6px;
  padding: 12px 24px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(0, 0, 0, 0.18);
}

.step-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.03);
  color: rgba(255, 255, 255, 0.72);
  text-align: left;
  cursor: pointer;
  min-width: 0;
}

.step-item.active {
  border-color: #60a5fa;
  background: rgba(59, 130, 246, 0.2);
  color: #fff;
}

.step-item.valid .step-index {
  background: rgba(16, 185, 129, 0.25);
  color: #6ee7b7;
  border-color: rgba(16, 185, 129, 0.45);
}

.step-item.missing .step-index {
  background: rgba(245, 158, 11, 0.2);
  color: #fcd34d;
  border-color: rgba(245, 158, 11, 0.45);
}

.step-index {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 700;
  flex-shrink: 0;
  border: 1px solid rgba(255, 255, 255, 0.2);
}

.step-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.step-text strong {
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.step-text small {
  font-size: 10px;
  color: rgba(255, 255, 255, 0.5);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wizard-body {
  flex: 1;
  overflow-y: auto;
  padding: 20px 24px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.wizard-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.panel-heading {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: #fff;
}

.panel-desc {
  margin: 0;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.58);
  line-height: 1.6;
}

.rule-card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
}

.rule-select-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 14px 16px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(0, 0, 0, 0.28);
  color: #e2e8f0;
  cursor: pointer;
  text-align: left;
}

.rule-select-card.active {
  border-color: #60a5fa;
  background: rgba(59, 130, 246, 0.18);
}

.rule-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
}

.rule-chip {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  color: #cbd5e1;
}

.rule-chip.active {
  background: rgba(59, 130, 246, 0.3);
  color: #93c5fd;
}

.form-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.form-grid-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.form-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.form-item label {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.78);
}

.form-item input,
.form-item select {
  padding: 9px 12px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(0, 0, 0, 0.32);
  color: #fff;
  font-size: 13px;
}

.form-item select option {
  background: #1e293b;
  color: #fff;
}

.input-action-row {
  display: flex;
  gap: 8px;
}

.input-action-row input {
  flex: 1;
}

.btn-primary-sm,
.btn-danger-sm,
.inline-jump-btn {
  padding: 8px 14px;
  border-radius: 8px;
  border: none;
  color: #fff;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.btn-primary-sm {
  background: #2563eb;
}

.btn-primary-sm:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-danger-sm {
  background: #dc2626;
}

.inline-jump-btn {
  margin-top: 8px;
  background: rgba(245, 158, 11, 0.25);
  border: 1px solid rgba(245, 158, 11, 0.5);
  color: #fef3c7;
}

.field-error {
  margin: 0;
  font-size: 12px;
  color: #f87171;
}

.field-warning {
  font-size: 12px;
  color: #fbbf24;
}

.field-hint {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.5);
}

.callout {
  padding: 10px 14px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.5;
}

.callout.warning {
  background: rgba(245, 158, 11, 0.12);
  border: 1px solid rgba(245, 158, 11, 0.35);
  color: #fde68a;
}

.callout.ok {
  background: rgba(16, 185, 129, 0.12);
  border: 1px solid rgba(16, 185, 129, 0.35);
  color: #a7f3d0;
}

.callout.error {
  background: rgba(239, 68, 68, 0.14);
  border: 1px solid rgba(239, 68, 68, 0.35);
  color: #fecaca;
}

.callout.info {
  background: rgba(59, 130, 246, 0.12);
  border: 1px solid rgba(59, 130, 246, 0.35);
  color: #bfdbfe;
}

.callout ul {
  margin: 6px 0 0 18px;
  padding: 0;
}

.runtime-status-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-radius: 10px;
  background: rgba(0, 0, 0, 0.26);
  border: 1px solid rgba(255, 255, 255, 0.08);
}

.status-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.status-label {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.65);
}

.badge {
  padding: 3px 10px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
  background: rgba(148, 163, 184, 0.2);
  color: #cbd5e1;
}

.badge.connected,
.badge.ready,
.badge.udp-streaming {
  background: rgba(34, 197, 94, 0.2);
  color: #4ade80;
}

.badge.connecting,
.badge.reconnecting,
.badge.registering,
.badge.udp-starting,
.badge.udp-listening,
.badge.udp-waiting-first-frame {
  background: rgba(251, 191, 36, 0.2);
  color: #fbbf24;
}

.badge.error,
.badge.udp-stalled,
.badge.udp-error {
  background: rgba(239, 68, 68, 0.2);
  color: #f87171;
}

.mini-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.72);
  font-family: var(--font-tech-mono, monospace);
}

.udp-test-actions {
  display: flex;
  gap: 10px;
}

.summary-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.summary-card {
  padding: 14px 16px;
  border-radius: 10px;
  background: rgba(0, 0, 0, 0.26);
  border: 1px solid rgba(255, 255, 255, 0.08);
}

.summary-card h5 {
  margin: 0 0 10px;
  font-size: 13px;
  color: #93c5fd;
}

.summary-card dl {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.summary-card dl > div {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-size: 12px;
}

.summary-card dt {
  color: rgba(255, 255, 255, 0.55);
}

.summary-card dd {
  margin: 0;
  color: #f1f5f9;
  text-align: right;
}

.summary-quick-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 14px;
}

.wizard-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 24px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(0, 0, 0, 0.32);
}

.hotkey-tip {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.55);
}

.diagnostic-result textarea {
  width: 100%;
  box-sizing: border-box;
  color: #deecfc;
  background: #101a28;
  border: 1px solid #49627b;
  border-radius: 6px;
  padding: 10px;
  line-height: 1.5;
  user-select: text;
}

.footer-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

kbd {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.1);
  border: 1px solid rgba(255, 255, 255, 0.2);
  font-size: 11px;
  font-family: var(--font-tech-mono, monospace);
}

@media (max-width: 820px) {
  .wizard-state-strip,
  .wizard-stepper,
  .form-grid-2,
  .form-grid-3,
  .summary-grid {
    grid-template-columns: 1fr;
  }
}
</style>
