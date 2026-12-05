<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import VideoSourceManager from '@/ui/settings/VideoSourceManager.vue'
import DashboardConfigManager, {
  type DashboardLayoutConfig
} from '@/ui/settings/DashboardConfigManager.vue'
import MqttCommandPanel from '@/ui/control/MqttCommandPanel.vue'
import RoboModeSettings from '@/ui/settings/RoboModeSettings.vue'
import { useDashboardStore } from '@/state'
import { useConnectionStore } from '@/state/telemetry/connectionStore'
import { competitionRuleManager } from '@/app/competitionRules'
import { mqttSessionController } from '@/app/mqttSessionLifecycle'
import {
  DEFAULT_MQTT_HOST,
  formatMqttBrokerUrl,
  parseMqttBrokerUrl,
  resolveMqttEndpoint,
  validateMqttHost,
  validateMqttPort
} from '@/communication/mqtt/mqttEndpoint'
import type { UdpCodecOption } from '@/ui/cockpit/useCockpitVideo'
import {
  GLOBAL_HOTKEY_GROUPS,
  formatHotkey,
  type GlobalHotkeyAction,
  type GlobalHotkeys
} from '@/ui/cockpit/useCockpitInput'

defineProps<{
  visible: boolean
  codecOptions: UdpCodecOption[]
  udpDecoderBackendLabel: string
  udpOutputResolutionLabel: string
  mqttActiveClientId: string | null
  globalHotkeys: GlobalHotkeys
  recordingHotkeyAction: GlobalHotkeyAction | null
  getCurrentDashboardConfig: () => DashboardLayoutConfig
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'apply-and-connect'): void
  (e: 'connect-mqtt'): void
  (e: 'disconnect-mqtt'): void
  (e: 'retry-rule-listener'): void
  (e: 'video-connected', connected: boolean): void
  (e: 'robot-change', robotName: string): void
  (e: 'open-crosshair-settings'): void
  (e: 'toggle-hud-edit'): void
  (e: 'reload-ui'): void
  (e: 'start-hotkey-recording', action: GlobalHotkeyAction): void
  (e: 'hotkey-recorder-keydown', event: KeyboardEvent): void
  (e: 'reset-global-hotkeys'): void
  (e: 'dashboard-config-loaded', config: DashboardLayoutConfig): void
  (e: 'dashboard-config-changed', filename: string): void
}>()

const store = useDashboardStore()
const connectionStore = useConnectionStore()

const {
  activeTab,
  isHudInteractive,
  videoSource,
  videoFilePath,
  selectedCameraId,
  wasConnected,
  isDebugMode,
  udpStreamStatus,
  udpStats,
  mqttStatus,
  mqttStats,
  robotTypes,
  selectedRobot
} = storeToRefs(store)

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

const activeRule = computed(() => competitionRuleManager.activeRule.value)
const activeOperatorPosition = computed(() => competitionRuleManager.activeOperatorPosition.value)
const mqttRuleSwitchNotice = computed(() => mqttSessionController.state.switchNotice)
const mqttLastError = computed(() => mqttSessionController.state.lastError)
const mqttRuleListenerStatus = computed(() => mqttSessionController.state.ruleListenerStatus)
const mqttRuleListenerError = computed(() => mqttSessionController.state.ruleListenerError)
const mqttTeardownInProgress = computed(() => mqttSessionController.state.teardownInProgress)
const mqttNeedsManualReconnect = computed(() => mqttSessionController.state.needsManualReconnect)

const robotOptions = computed<Array<{ value: string; label: string }>>(() =>
  robotTypes.value.map((robot) => ({
    label: robot,
    value: robot
  }))
)

const ipAddress = ref(DEFAULT_MQTT_HOST)
const mqttHostValidation = computed(() => validateMqttHost(ipAddress.value))
const ipAddressError = computed(() => {
  const result = mqttHostValidation.value
  return result.ok ? '' : result.error
})

const mqttEndpointValidation = computed(() => {
  const host = mqttHostValidation.value
  if (!host.ok) return host
  return resolveMqttEndpoint({
    brokerUrl: mqttConfig.value.brokerUrl,
    port: mqttConfig.value.port
  })
})
const mqttEndpointValid = computed(() => mqttEndpointValidation.value.ok)

const mqttEndpointError = computed(() =>
  mqttEndpointValidation.value.ok ? mqttLastError.value : mqttEndpointValidation.value.error
)

function requestMqttConnection(): void {
  if (mqttEndpointValid.value && !mqttTeardownInProgress.value) {
    emit('connect-mqtt')
  }
}

function markMqttEndpointChanged(reason: string): void {
  console.log(`[MQTT] Endpoint changed (${reason}); manual reconnect required`)
  mqttSessionController.markEndpointChanged(reason)
}

watch(
  () => mqttConfig.value.brokerUrl,
  (brokerUrl, previousBrokerUrl) => {
    const parsed = parseMqttBrokerUrl(brokerUrl, mqttConfig.value.port)
    if (!parsed.ok) {
      if (previousBrokerUrl !== undefined && previousBrokerUrl !== brokerUrl) {
        markMqttEndpointChanged('brokerUrl')
      }
      return
    }

    if (parsed.host !== ipAddress.value) {
      ipAddress.value = parsed.host
    }

    if (mqttConfig.value.port !== parsed.port) {
      mqttConfig.value = {
        ...mqttConfig.value,
        port: parsed.port
      }
    }

    if (previousBrokerUrl !== undefined && previousBrokerUrl !== brokerUrl) {
      markMqttEndpointChanged('brokerUrl')
    }
  },
  { immediate: true }
)

watch(
  () => mqttConfig.value.port,
  (port, previousPort) => {
    const portResult = validateMqttPort(port)
    const hostResult = mqttHostValidation.value
    if (portResult.ok && hostResult.ok && parseMqttBrokerUrl(mqttConfig.value.brokerUrl, port).ok) {
      const nextBrokerUrl = formatMqttBrokerUrl(hostResult.host, portResult.port)
      if (mqttConfig.value.brokerUrl !== nextBrokerUrl) {
        mqttConfig.value = {
          ...mqttConfig.value,
          brokerUrl: nextBrokerUrl
        }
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
    const hostResult = validateMqttHost(host)
    if (hostResult.ok) {
      const portResult = validateMqttPort(mqttConfig.value.port)
      if (portResult.ok) {
        const nextBrokerUrl = formatMqttBrokerUrl(hostResult.host, portResult.port)
        if (mqttConfig.value.brokerUrl !== nextBrokerUrl) {
          mqttConfig.value = {
            ...mqttConfig.value,
            brokerUrl: nextBrokerUrl
          }
        }
      }

      if ((udpConfig.value.sourceHost || '') !== hostResult.host) {
        udpConfig.value = {
          ...udpConfig.value,
          sourceHost: hostResult.host
        }
      }
    }

    if (previousHost !== undefined && previousHost.trim() !== host.trim()) {
      markMqttEndpointChanged('ip')
    }
  },
  { immediate: true }
)

const tabsContentEl = ref<HTMLDivElement | null>(null)
const dashboardConfigRef = ref<InstanceType<typeof DashboardConfigManager> | null>(null)
const currentConfigFilename = computed(
  () => dashboardConfigRef.value?.currentConfigFilename || ''
)

defineExpose({
  currentConfigFilename,
  mqttEndpointValid
})
</script>

<template>
  <Transition name="modal-fade">
    <div v-if="visible" class="modal-backdrop" @click="emit('close')">
      <div class="modal-content settings-modal" @click.stop>
        <button class="modal-close-btn" title="Close" @click="emit('close')">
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
              @video-connected="emit('video-connected', $event)"
            />

            <!-- 界面配置管理 -->
            <div class="config-divider"></div>
            <DashboardConfigManager
              ref="dashboardConfigRef"
              :get-current-config="getCurrentDashboardConfig"
              @config-loaded="emit('dashboard-config-loaded', $event)"
              @config-changed="emit('dashboard-config-changed', $event)"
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
                <span v-if="ipAddressError" class="input-hint error">
                  {{ ipAddressError }}
                </span>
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
                <p class="codec-hint">
                  原生硬解直接显示 H.265 视频；不支持时可切换兼容显示。更改后重新连接生效。
                </p>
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
                      <span class="stat-value">
                        {{ (udpStats.bitrate / 1024 / 1024).toFixed(2) }} Mbps
                      </span>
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
                    :disabled="mqttTeardownInProgress || !mqttEndpointValid"
                    @click="requestMqttConnection"
                  >
                    {{ mqttTeardownInProgress ? '断开旧连接中...' : '连接' }}
                  </button>
                  <button
                    v-else
                    class="inline-action-btn disconnect"
                    :disabled="mqttTeardownInProgress"
                    @click="emit('disconnect-mqtt')"
                  >
                    断开
                  </button>
                </div>
                <span class="input-hint">
                  本机默认填 mqtt://127.0.0.1:3333；仅支持 mqtt://（明文 TCP），连接其他电脑时替换其中的 IP。
                </span>
                <span v-if="mqttEndpointError" class="input-hint error">
                  {{ mqttEndpointError }}
                </span>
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
                  min="1"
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
                  <span v-if="!activeOperatorPosition" class="input-hint warning">
                    当前规则尚未设置有效操控位置，请先在「机器人」页选择阵营与岗位
                  </span>
                  <span
                    v-else-if="
                      mqttStatus === 'connected' && mqttConfig.clientId.trim() !== mqttActiveClientId
                    "
                    class="input-hint warning"
                  >
                    操控位置已更改，请手动重新连接生效
                  </span>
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

              <!-- MQTT 传输与规则监听状态（分离呈现） -->
              <div class="mqtt-status-section">
                <div class="status-row-inline">
                  <span class="status-label">MQTT 传输:</span>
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
                <div class="status-row-inline status-row-secondary">
                  <span class="status-label">规则监听:</span>
                  <span
                    class="status-badge mqtt-status"
                    :class="{
                      connected: mqttRuleListenerStatus === 'ready',
                      connecting: mqttRuleListenerStatus === 'registering',
                      disconnected: mqttRuleListenerStatus === 'idle',
                      error: mqttRuleListenerStatus === 'error'
                    }"
                  >
                    {{
                      mqttRuleListenerStatus === 'ready'
                        ? '已就绪'
                        : mqttRuleListenerStatus === 'registering'
                          ? '注册中...'
                          : mqttRuleListenerStatus === 'error'
                            ? '注册失败（未就绪）'
                            : '未启动'
                    }}
                  </span>
                  <button
                    v-if="mqttStatus === 'connected' && mqttRuleListenerStatus === 'error'"
                    type="button"
                    class="inline-action-btn retry-listener-btn"
                    :disabled="mqttTeardownInProgress"
                    @click="emit('retry-rule-listener')"
                  >
                    重试规则监听
                  </button>
                </div>
                <span
                  v-if="mqttStatus === 'connected' && mqttRuleListenerStatus === 'error'"
                  class="input-hint error"
                >
                  MQTT 传输已连接，但规则监听注册失败（{{ mqttRuleListenerError || '未知错误' }}），暂无法接收赛场状态数据。可点击「重试规则监听」或「断开」后重新连接。
                </span>
                <span
                  v-else-if="mqttStatus === 'connected' && mqttRuleListenerStatus === 'registering'"
                  class="input-hint warning"
                >
                  MQTT 传输已连接，正在注册规则监听…
                </span>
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
                    <div v-if="connectionStore.lastMessageTime > 0" class="stat-item">
                      <span class="stat-label">最后消息:</span>
                      <span class="stat-value">
                        {{ new Date(connectionStore.lastMessageTime).toLocaleTimeString() }}
                      </span>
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
              <MqttCommandPanel v-if="isDebugMode" :connected="mqttStatus === 'connected'" />
            </div>
          </div>

          <!-- 机器人标签页 -->
          <div v-show="activeTab === 'robot'" class="tab-panel">
            <RoboModeSettings
              v-model="selectedRobot"
              :robot-options="robotOptions"
              @robot-change="emit('robot-change', $event)"
            />

            <div
              v-if="mqttRuleSwitchNotice"
              class="hint-text"
              style="margin-top: 12px; color: #fcd34d"
            >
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

          <!-- 键位标签页 -->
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
              <div
                class="hotkey-groups"
                @keydown.capture="emit('hotkey-recorder-keydown', $event)"
              >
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
                    @click="emit('start-hotkey-recording', item.action)"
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
                <button
                  class="modal-button-secondary"
                  type="button"
                  @click="emit('reset-global-hotkeys')"
                >
                  恢复默认键位
                </button>
              </div>
              <div class="hint-text">
                点击某一行后按下新键即可绑定；按 Esc 取消录入。若新键与已有动作冲突，会自动交换键位。
              </div>
            </div>
          </div>

          <!-- 显示标签页 -->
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
              <button class="action-card" @click="emit('open-crosshair-settings')">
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
              <button class="action-card" @click="emit('reload-ui')">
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
            <button
              class="modal-button-secondary hud-edit-btn"
              :class="{ active: isHudInteractive }"
              @click="emit('toggle-hud-edit')"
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
            <button class="modal-button-secondary" @click="emit('close')">
              关闭
            </button>
            <button class="modal-button-primary" @click="emit('apply-and-connect')">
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
</template>

<style scoped>
.settings-modal {
  width: 720px !important;
  max-width: 95vw;
  max-height: 85vh;
  display: flex;
  flex-direction: column;
  background-color: rgba(25, 28, 38, 0.65);
  backdrop-filter: blur(30px) saturate(1.2);
  -webkit-backdrop-filter: blur(30px) saturate(1.2);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 16px;
  box-shadow:
    inset 0 1px 1px rgba(255, 255, 255, 0.05),
    0 25px 50px -12px rgba(0, 0, 0, 0.5);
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

.tabs-content {
  flex: 1;
  overflow-y: auto;
  padding: 24px 28px;
  min-height: 320px;
  overscroll-behavior-y: auto;
  -webkit-overflow-scrolling: touch;
  will-change: scroll-position;
  contain: layout paint;
  scroll-behavior: smooth;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.15) transparent;
}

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
  contain: content;
}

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

.input-hint.error {
  color: #f87171;
  font-style: normal;
}

.codec-hint {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.5);
  margin-top: 6px;
  line-height: 1.4;
}

.form-grid-2col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin-bottom: 16px;
}

.udp-status-section,
.mqtt-status-section {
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

.status-row-secondary {
  margin-top: 8px;
}

.retry-listener-btn {
  padding: 5px 12px;
  font-size: 12px;
}

.status-row-inline .status-label {
  font-size: 13px;
  color: rgba(255, 255, 255, 0.6);
}

.udp-status,
.mqtt-status {
  font-size: 12px;
  font-weight: 600;
  padding: 4px 12px;
  border-radius: 6px;
}

.udp-status.connected,
.mqtt-status.connected {
  background: rgba(34, 197, 94, 0.2);
  color: #4ade80;
}

.udp-status.connecting,
.mqtt-status.connecting {
  background: rgba(251, 191, 36, 0.2);
  color: #fbbf24;
  animation: pulse 1.5s infinite;
}

.udp-status.disconnected,
.mqtt-status.disconnected {
  background: rgba(156, 163, 175, 0.2);
  color: #9ca3af;
}

.udp-status.error,
.mqtt-status.error {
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

.mqtt-stats {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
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
</style>
