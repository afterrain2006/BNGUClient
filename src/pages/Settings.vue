<template>
  <div class="settings-root">
    <!-- 固定标题区域 -->
    <div class="settings-header">
      <div class="header-main">
        <div>
          <h1 class="settings-title">自定义设置</h1>
          <p class="settings-subtitle">
            HUD、准星、显示、快捷键、规则可选项、高级网络解码与调试工具（与连接向导共用一套配置）
          </p>
        </div>
        <div class="header-actions">
          <button
            type="button"
            class="action-btn secondary"
            :disabled="!setup.canSaveOffline.value"
            @click="handleSaveOffline"
          >
            离线保存配置
          </button>
          <button
            type="button"
            class="action-btn primary"
            @click="openSetupWizard()"
          >
            打开连接向导
          </button>
        </div>
      </div>

      <div v-if="saveFeedback" class="feedback-bar" :class="saveFeedback.type">
        {{ saveFeedback.message }}
      </div>

      <nav class="settings-subnav" aria-label="自定义设置分类">
        <button
          v-for="tab in categoryTabs"
          :key="tab.id"
          type="button"
          class="subnav-btn"
          :class="{ active: activeCategory === tab.id }"
          @click="activeCategory = tab.id"
        >
          {{ tab.label }}
        </button>
      </nav>
    </div>

    <!-- 可滚动内容区域 -->
    <div class="settings-container">
      <!-- 分类 1：HUD、准星与显示 -->
      <template v-if="activeCategory === 'display'">
        <div class="settings-section">
          <div class="section-header">
            <div class="section-icon rule">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect>
                <line x1="8" y1="21" x2="16" y2="21"></line>
                <line x1="12" y1="17" x2="12" y2="21"></line>
              </svg>
            </div>
            <div>
              <h3 class="section-title">HUD 与准星</h3>
              <p class="section-desc">复用现有 HUD 布局管理、面板编辑与准星配置</p>
            </div>
          </div>

          <div class="control-row-grid">
            <div class="toggle-item">
              <div class="toggle-info">
                <span class="toggle-label">使用自定义 HUD 面板</span>
                <span class="toggle-desc">开启后显示可拖拽自定义 HUD 模板，关闭时使用紧凑状态面板</span>
              </div>
              <label class="toggle-switch">
                <input v-model="customHudModel" type="checkbox" />
                <span class="toggle-slider"></span>
              </label>
            </div>

            <div class="toggle-item">
              <div class="toggle-info">
                <span class="toggle-label">专注模式（F10 隐藏状态面板）</span>
                <span class="toggle-desc">保留 F10 快捷键切换，减少画面遮挡</span>
              </div>
              <label class="toggle-switch">
                <input v-model="focusModeModel" type="checkbox" />
                <span class="toggle-slider"></span>
              </label>
            </div>

            <div class="toggle-item">
              <div class="toggle-info">
                <span class="toggle-label">F11 全屏切换</span>
                <span class="toggle-desc">按 F11 键快速切换全屏模式</span>
              </div>
              <label class="toggle-switch">
                <input v-model="isF11Enabled" type="checkbox" />
                <span class="toggle-slider"></span>
              </label>
            </div>
          </div>

          <div class="quick-action-strip">
            <button type="button" class="action-btn secondary" @click="bridge?.openCrosshairSettings()">
              配置准星样式
            </button>
            <button type="button" class="action-btn secondary" @click="bridge?.openWorkbench()">
              进入 HUD 面板工作台
            </button>
            <button type="button" class="action-btn secondary" @click="bridge?.toggleHudEdit()">
              切换 HUD 交互编辑
            </button>
          </div>

          <div class="zoom-control-row">
            <div class="toggle-info">
              <span class="toggle-label">图传缩放倍率：{{ videoZoomDisplay }}</span>
              <span class="toggle-desc">保存为公共显示偏好，切换赛季时保持不变</span>
            </div>
            <div class="zoom-slider-group">
              <input
                type="range"
                min="1"
                max="3"
                step="0.1"
                :value="videoZoomValue"
                @input="handleVideoZoomInput"
              />
              <button type="button" class="action-btn secondary" @click="bridge?.resetVideoZoom()">
                重置 1.0x
              </button>
            </div>
          </div>
        </div>

        <div class="settings-section">
          <div class="section-header">
            <div class="section-icon info">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M12 2L2 7l10 5 10-5-10-5z"></path>
                <path d="M2 17l10 5 10-5"></path>
                <path d="M2 12l10 5 10-5"></path>
              </svg>
            </div>
            <div>
              <h3 class="section-title">HUD 布局配置管理</h3>
              <p class="section-desc">加载、保存与切换本地 HUD 界面配置方案</p>
            </div>
          </div>
          <DashboardConfigManager
            ref="dashboardConfigRef"
            :get-current-config="getCurrentDashboardConfig"
            @config-loaded="handleDashboardConfigLoaded"
            @config-changed="handleDashboardConfigChanged"
          />
        </div>

        <!-- 规则声明中的自定义可选项 -->
        <div class="settings-section">
          <div class="section-header">
            <div class="section-icon rule">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <circle cx="12" cy="12" r="3"></circle>
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>
              </svg>
            </div>
            <div>
              <h3 class="section-title">规则可选配置（{{ activeRule.label }}）</h3>
              <p class="section-desc">
                由当前比赛规则声明动态提供；如需切换赛季或身份，可点下方卡片或打开连接向导
              </p>
            </div>
          </div>

          <RuleConfigSchemaRenderer
            :schema="activeRule.configSchema"
            :model-value="setup.activeRuleSchemaValues.value"
            section="custom-settings"
            @update:field="handleRuleFieldUpdate"
          />

          <div class="rule-cards" style="margin-top: 16px">
            <button
              v-for="rule in registeredRules"
              :key="rule.id"
              type="button"
              class="rule-card"
              :class="{ active: activeRuleId === rule.id }"
              @click="handleSelectRule(rule.id)"
            >
              <div class="rule-card-header">
                <span class="rule-card-title">{{ rule.label }}</span>
                <span v-if="activeRuleId === rule.id" class="rule-badge active">当前使用</span>
                <span v-else class="rule-badge">{{ rule.id }}</span>
              </div>
              <div class="rule-card-meta">
                <span class="rule-meta-label">已保存岗位：</span>
                <span v-if="positionsByRule[rule.id]" class="rule-meta-value">
                  {{ positionsByRule[rule.id]?.displayLabel }}（ID {{ positionsByRule[rule.id]?.robotId }}）
                </span>
                <span v-else class="rule-meta-empty">未选择操控位置</span>
              </div>
            </button>
          </div>
          <div v-if="ruleSwitchNotice" class="rule-status-banner notice">
            <span>{{ ruleSwitchNotice }}</span>
          </div>
        </div>
      </template>

      <!-- 分类 2：全局快捷键 -->
      <template v-else-if="activeCategory === 'hotkeys'">
        <div class="settings-section">
          <div class="section-header">
            <div class="section-icon window">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <rect x="2" y="5" width="20" height="14" rx="2"></rect>
                <line x1="6" y1="10" x2="6.01" y2="10"></line>
                <line x1="10" y1="10" x2="10.01" y2="10"></line>
                <line x1="14" y1="10" x2="14.01" y2="10"></line>
                <line x1="18" y1="10" x2="18.01" y2="10"></line>
                <line x1="7" y1="15" x2="17" y2="15"></line>
              </svg>
            </div>
            <div>
              <h3 class="section-title">全局快捷键</h3>
              <p class="section-desc">
                点击任意按键开始录制；录制中按 Esc 仅取消当前录制，不会关闭自定义设置。保留 F8、F10、F11 默认用途。
              </p>
            </div>
          </div>

          <div
            v-for="group in GLOBAL_HOTKEY_GROUPS"
            :key="group.title"
            class="hotkey-group"
          >
            <h4 class="hotkey-group-title">{{ group.title }}</h4>
            <div class="hotkey-list">
              <div
                v-for="item in group.actions"
                :key="item.action"
                class="hotkey-row"
              >
                <div class="toggle-info">
                  <span class="toggle-label">{{ item.label }}</span>
                  <span class="toggle-desc">{{ item.description }}</span>
                </div>
                <button
                  type="button"
                  class="hotkey-btn"
                  :class="{ recording: recordingHotkeyAction === item.action }"
                  @click="bridge?.startHotkeyRecording(item.action)"
                >
                  {{
                    recordingHotkeyAction === item.action
                      ? '请按键（Esc 取消）...'
                      : formatHotkey(globalHotkeys[item.action])
                  }}
                </button>
              </div>
            </div>
          </div>

          <div class="quick-action-strip" style="margin-top: 16px">
            <button type="button" class="action-btn secondary" @click="bridge?.resetGlobalHotkeys()">
              恢复默认快捷键
            </button>
          </div>
        </div>
      </template>

      <!-- 分类 3：高级网络、解码与机器人视图 -->
      <template v-else-if="activeCategory === 'advanced'">
        <div class="settings-section">
          <div class="section-header">
            <div class="section-icon info">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <polygon points="23 7 16 12 23 17 23 7"></polygon>
                <rect x="1" y="5" width="15" height="14" rx="2" ry="2"></rect>
              </svg>
            </div>
            <div>
              <h3 class="section-title">高级网络与视频解码</h3>
              <p class="section-desc">
                UDP 参数与连接向导实时共用；来源 IP 过滤独立于 MQTT 主机，可随时单独测试图传。
              </p>
            </div>
          </div>

          <VideoSourceManager
            :video-source="setup.draft.common.udp.videoSource"
            :selected-camera-id="setup.draft.common.udp.selectedCameraId"
            :video-file-path="setup.draft.common.udp.videoFilePath"
            :connected="wasConnected"
            :udp-config="udpConfigForManager"
            @update:video-source="handleVideoSourceChange"
            @update:selected-camera-id="handleCameraChange"
            @update:video-file-path="handleVideoFileChange"
            @update:udp-config="handleUdpConfigPartial"
            @video-connected="bridge?.handleVideoConnected($event)"
          />

          <div class="advanced-udp-grid">
            <div class="form-item">
              <label for="adv-udp-bind-host">本机绑定地址 (host)</label>
              <input
                id="adv-udp-bind-host"
                type="text"
                :value="setup.draft.common.udp.host"
                placeholder="0.0.0.0"
                @input="handleUdpHostInput"
              />
            </div>
            <div class="form-item">
              <label for="adv-udp-source-host">来源 IP 过滤 (sourceHost，独立于 MQTT)</label>
              <input
                id="adv-udp-source-host"
                type="text"
                :value="setup.draft.common.udp.sourceHost"
                placeholder="留空接收任意来源"
                @input="handleUdpSourceHostInput"
              />
            </div>
            <div class="form-item">
              <label for="adv-udp-port">监听端口</label>
              <input
                id="adv-udp-port"
                type="number"
                min="1"
                max="65535"
                :value="setup.draft.common.udp.port"
                @input="handleUdpPortInput"
              />
            </div>
            <div class="form-item">
              <label for="adv-udp-codec">编码类型</label>
              <select
                id="adv-udp-codec"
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
              <label for="adv-udp-renderer">显示方式</label>
              <select
                id="adv-udp-renderer"
                :value="setup.draft.common.udp.renderer"
                @change="handleUdpRendererChange"
              >
                <option value="auto">自动（GPU 优先，FFmpeg 备用）</option>
                <option value="native">原生硬解（Windows）</option>
                <option value="mjpeg">兼容显示（FFmpeg / MJPEG）</option>
              </select>
            </div>
            <div class="form-item">
              <label for="adv-udp-buffer">缓冲区大小</label>
              <select
                id="adv-udp-buffer"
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

          <div class="quick-action-strip" style="margin-top: 12px">
            <button
              type="button"
              class="action-btn primary"
              :disabled="!setup.canStartUdp.value"
              @click="handleStartUdpTest"
            >
              应用快照并测试 UDP
            </button>
            <button
              v-if="udpRuntimePhase !== 'idle'"
              type="button"
              class="action-btn secondary"
              @click="bridge?.stopUdpStream()"
            >
              停止 UDP
            </button>
            <span class="udp-runtime-inline">
              状态：{{ udpRuntimeLabel }} · 解码 {{ udpDecoderBackendLabel }} · {{ udpOutputResolutionLabel }}
            </span>
          </div>
        </div>

        <div class="settings-section">
          <div class="section-header">
            <div class="section-icon rule">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
                <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
              </svg>
            </div>
            <div>
              <h3 class="section-title">机器人视图与性能档位</h3>
              <p class="section-desc">查看机器人独立于操控身份；也可在此发送底盘/发射机构性能指令</p>
            </div>
          </div>
          <RoboModeSettings
            :model-value="selectedRobot"
            :robot-options="robotOptions"
            @update:model-value="handleRobotViewChange"
            @robot-change="handleRobotViewChange"
            @operator-position-change="handleOperatorPositionSynced"
          />
        </div>
      </template>

      <!-- 分类 4：调试与系统 -->
      <template v-else-if="activeCategory === 'debug'">
        <div class="settings-section">
          <div class="section-header">
            <div class="section-icon window">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M12 8v4l3 3"></path>
                <circle cx="12" cy="12" r="10"></circle>
              </svg>
            </div>
            <div>
              <h3 class="section-title">调试选项</h3>
              <p class="section-desc">开发/测试场景使用，普通比赛请保持关闭</p>
            </div>
          </div>
          <div class="toggle-item">
            <div class="toggle-info">
              <span class="toggle-label">调试模式</span>
              <span class="toggle-desc">启用摄像头/本地视频源与 MQTT 指令调试面板</span>
            </div>
            <label class="toggle-switch">
              <input v-model="isDebugMode" type="checkbox" />
              <span class="toggle-slider"></span>
            </label>
          </div>

          <div v-if="isDebugMode" style="margin-top: 16px">
            <MqttCommandPanel :connected="connectionStore.connected" />
          </div>
        </div>

        <div class="settings-section">
          <div class="section-header">
            <div class="section-icon info">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <circle cx="12" cy="12" r="10"></circle>
                <line x1="12" y1="16" x2="12" y2="12"></line>
                <line x1="12" y1="8" x2="12.01" y2="8"></line>
              </svg>
            </div>
            <div>
              <h3 class="section-title">版本信息</h3>
              <p class="section-desc">客户端运行环境</p>
            </div>
          </div>
          <Versions />
        </div>

        <div class="settings-section danger-zone">
          <div class="section-header">
            <div class="section-icon danger">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
                <line x1="12" y1="9" x2="12" y2="13"></line>
                <line x1="12" y1="17" x2="12.01" y2="17"></line>
              </svg>
            </div>
            <div>
              <h3 class="section-title danger">危险操作</h3>
              <p class="section-desc">请谨慎操作</p>
            </div>
          </div>
          <button type="button" class="exit-btn" @click="showExitConfirmation">
            退出客户端
          </button>
        </div>
      </template>
    </div>

    <!-- 确认对话框 -->
    <ConfirmationDialog
      v-if="isExitDialogVisible"
      title="退出确认"
      message="确定退出自定义客户端吗？"
      @confirm="handleExitConfirm"
      @cancel="handleExitCancel"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import type { WizardStepKey } from '@core/rules/configSchema'
import Versions from '@/ui/common/Versions.vue'
import ConfirmationDialog from '@/ui/common/ConfirmationDialog.vue'
import DashboardConfigManager, {
  type DashboardLayoutConfig
} from '@/ui/settings/DashboardConfigManager.vue'
import VideoSourceManager from '@/ui/settings/VideoSourceManager.vue'
import RoboModeSettings from '@/ui/settings/RoboModeSettings.vue'
import MqttCommandPanel from '@/ui/control/MqttCommandPanel.vue'
import RuleConfigSchemaRenderer from '@/ui/setup/RuleConfigSchemaRenderer.vue'
import { CUSTOM_SETTINGS_BRIDGE_KEY } from '@/ui/setup/customSettingsBridge'
import {
  DEFAULT_GLOBAL_HOTKEYS,
  GLOBAL_HOTKEY_GROUPS,
  formatHotkey
} from '@/ui/cockpit/useCockpitInput'
import { useDashboardStore } from '@/state'
import { useConnectionStore } from '@/state/telemetry/connectionStore'
import { mqttSessionController } from '@/app/mqttSessionLifecycle'
import {
  competitionRuleManager,
  type CompetitionRuleId,
  type OperatorPositionRecord
} from '@/app/competitionRules'
import { setupConfigStore } from '@/app/setupConfigStore'

type SettingsCategory = 'display' | 'hotkeys' | 'advanced' | 'debug'

const categoryTabs: Array<{ id: SettingsCategory; label: string }> = [
  { id: 'display', label: 'HUD、准星与显示' },
  { id: 'hotkeys', label: '快捷键' },
  { id: 'advanced', label: '高级网络与解码' },
  { id: 'debug', label: '调试与系统' }
]

const activeCategory = ref<SettingsCategory>('display')
const bridge = inject(CUSTOM_SETTINGS_BRIDGE_KEY, null)
const setup = setupConfigStore

const dashboardStore = useDashboardStore()
const { isDebugMode, wasConnected, robotTypes, selectedRobot } = storeToRefs(dashboardStore)
const connectionStore = useConnectionStore()

const registeredRules = computed(() => competitionRuleManager.registeredRules.value)
const activeRuleId = computed(() => competitionRuleManager.state.activeRuleId)
const activeRule = computed(() => competitionRuleManager.activeRule.value)
const positionsByRule = computed(() => competitionRuleManager.state.positionsByRule)
const ruleSwitchNotice = ref('')
const saveFeedback = ref<{ type: 'ok' | 'error'; message: string } | null>(null)

const dashboardConfigRef = ref<InstanceType<typeof DashboardConfigManager> | null>(null)
watch(
  () => dashboardConfigRef.value?.currentConfigFilename || '',
  (filename) => {
    bridge?.setCurrentDashboardConfigFilename(filename)
  }
)

const customHudModel = computed({
  get: () => bridge?.customHudMode.value ?? setup.draft.common.display.hudPresentation === 'custom',
  set: (val: boolean) => {
    if (bridge) {
      bridge.setCustomHudMode(val)
    } else {
      setup.updateDisplayDraft({ hudPresentation: val ? 'custom' : 'compact' })
    }
  }
})

const focusModeModel = computed({
  get: () => bridge?.focusMode.value ?? false,
  set: (val: boolean) => {
    if (bridge && bridge.focusMode.value !== val) {
      bridge.toggleFocusMode()
    }
  }
})

const videoZoomValue = computed(() => bridge?.videoZoom.value ?? setup.draft.common.display.videoZoom)
const videoZoomDisplay = computed(() => `${videoZoomValue.value.toFixed(1)}x`)

const globalHotkeys = computed(() => bridge?.globalHotkeys.value ?? DEFAULT_GLOBAL_HOTKEYS)
const recordingHotkeyAction = computed(() => bridge?.recordingHotkeyAction.value ?? null)
const codecOptions = computed(() => bridge?.codecOptions.value ?? [
  { value: 'auto' as const, label: '自动识别', disabled: false },
  { value: 'h265' as const, label: 'HEVC / H.265', disabled: false },
  { value: 'mjpeg' as const, label: 'MJPEG', disabled: false }
])
const udpDecoderBackendLabel = computed(() => bridge?.udpDecoderBackendLabel.value ?? '未启动')
const udpOutputResolutionLabel = computed(() => bridge?.udpOutputResolutionLabel.value ?? '未就绪')
const udpRuntimePhase = computed(() => bridge?.udpRuntimePhase.value ?? 'idle')
const udpRuntimeLabel = computed(() => bridge?.udpRuntimeLabel.value ?? '未启动')

const robotOptions = computed(() =>
  robotTypes.value.map((robot) => ({
    label: robot,
    value: robot
  }))
)

const udpConfigForManager = computed(() => ({
  host: setup.draft.common.udp.host,
  sourceHost: setup.draft.common.udp.sourceHost,
  port:
    typeof setup.draft.common.udp.port === 'number'
      ? setup.draft.common.udp.port
      : Number(setup.draft.common.udp.port) || 3334,
  bufferSize: setup.draft.common.udp.bufferSize,
  codec: setup.draft.common.udp.codec,
  renderer: setup.draft.common.udp.renderer
}))

function openSetupWizard(step?: WizardStepKey): void {
  bridge?.openSetupWizard(step)
}

function handleVideoZoomInput(event: Event): void {
  const value = Number((event.target as HTMLInputElement).value)
  if (!Number.isFinite(value)) return
  if (bridge) {
    bridge.setVideoZoom(value)
  } else {
    setup.updateDisplayDraft({ videoZoom: value })
  }
}

function getCurrentDashboardConfig(): DashboardLayoutConfig {
  return (
    bridge?.getCurrentDashboardConfig() ?? {
      name: '默认配置',
      version: '1.0',
      createdAt: '',
      modifiedAt: '',
      panels: []
    }
  )
}

function handleDashboardConfigLoaded(config: DashboardLayoutConfig): void {
  bridge?.handleDashboardConfigLoaded(config)
}

function handleDashboardConfigChanged(filename: string): void {
  bridge?.handleDashboardConfigChanged(filename)
  bridge?.setCurrentDashboardConfigFilename(filename)
}

function handleRuleFieldUpdate(payload: { key: string; value: unknown }): void {
  setup.updateRuleField(payload.key, payload.value)
}

function handleSelectRule(ruleId: CompetitionRuleId): void {
  const sessionStatus = mqttSessionController.state.status
  const wasActiveSession =
    connectionStore.connected ||
    sessionStatus === 'connected' ||
    sessionStatus === 'connecting' ||
    sessionStatus === 'reconnecting' ||
    mqttSessionController.state.teardownInProgress
  const changed = setup.selectRule(ruleId)
  if (!changed) return

  const targetRule = competitionRuleManager.activeRule.value
  const targetPos = competitionRuleManager.activeOperatorPosition.value
  if (wasActiveSession) {
    ruleSwitchNotice.value = `已切换为 ${targetRule.label}：已退出操控、断开旧连接并清除旧会话状态。请打开连接向导核对身份后手动重新连接。`
  } else if (!targetPos) {
    ruleSwitchNotice.value = `已切换为 ${targetRule.label}：当前规则尚无已保存的有效操控位置，请打开连接向导步骤 2 选择。`
  } else {
    ruleSwitchNotice.value = `已切换为 ${targetRule.label}，已恢复该规则操控位置：${targetPos.displayLabel}（ID ${targetPos.robotId}）。公共端点、UDP 与显示偏好已保留。`
  }
}

function handleVideoSourceChange(source: 'camera' | 'file' | 'udp'): void {
  setup.updateUdpDraft({ videoSource: source })
}

function handleCameraChange(cameraId: string): void {
  if (setup.draft.common.udp.videoSource !== 'camera') return
  if (setup.draft.common.udp.selectedCameraId === cameraId) return
  setup.updateUdpDraft({ selectedCameraId: cameraId })
}

function handleVideoFileChange(path: string): void {
  if (setup.draft.common.udp.videoFilePath === path) return
  setup.updateUdpDraft({ videoFilePath: path })
}

function handleUdpConfigPartial(partial: {
  host?: string
  sourceHost?: string
  port?: number
  bufferSize?: number
  codec?: string
  renderer?: 'auto' | 'native' | 'mjpeg'
}): void {
  const codec =
    partial.codec === 'auto' || partial.codec === 'mjpeg' || partial.codec === 'h265'
      ? partial.codec
      : undefined
  const current = setup.draft.common.udp
  const next: Partial<typeof current> = {}
  if (partial.host !== undefined && partial.host !== current.host) next.host = partial.host
  if (partial.sourceHost !== undefined && partial.sourceHost !== current.sourceHost) {
    next.sourceHost = partial.sourceHost
  }
  if (partial.port !== undefined && Number(partial.port) !== Number(current.port)) {
    next.port = partial.port
  }
  if (partial.bufferSize !== undefined && partial.bufferSize !== current.bufferSize) {
    next.bufferSize = partial.bufferSize
  }
  if (codec !== undefined && codec !== current.codec) next.codec = codec
  if (partial.renderer !== undefined && partial.renderer !== current.renderer) {
    next.renderer = partial.renderer
  }
  if (Object.keys(next).length > 0) {
    setup.updateUdpDraft(next)
  }
}

function handleUdpHostInput(event: Event): void {
  setup.updateUdpDraft({ host: (event.target as HTMLInputElement).value })
}

function handleUdpSourceHostInput(event: Event): void {
  setup.updateUdpDraft({ sourceHost: (event.target as HTMLInputElement).value })
}

function handleUdpPortInput(event: Event): void {
  const raw = (event.target as HTMLInputElement).value
  setup.updateUdpDraft({ port: raw === '' ? '' : Number(raw) })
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
    saveFeedback.value = { type: 'error', message: res.error }
    return
  }
  saveFeedback.value = null
  bridge?.startUdpStream(res.snapshot)
}

function handleRobotViewChange(robotName: string): void {
  if (!robotName || robotName === setup.activeRuleDraft.value.viewRobotName) return
  if (bridge) {
    bridge.handleRobotChange(robotName)
  } else {
    setup.updateRuleField('viewRobotName', robotName)
  }
}

function handleOperatorPositionSynced(position: OperatorPositionRecord): void {
  setup.updateRuleField('team', position.team)
  setup.updateRuleField('roleKey', position.roleKey)
}

function handleSaveOffline(): void {
  const res = setup.saveDraftOffline()
  if (!res.ok) {
    saveFeedback.value = { type: 'error', message: res.error }
    return
  }
  saveFeedback.value = { type: 'ok', message: '自定义设置与公共配置已离线保存。' }
}

const isExitDialogVisible = ref(false)
const F11_STORAGE_KEY = 'bnguclient.f11Enabled'
const isF11Enabled = ref(localStorage.getItem(F11_STORAGE_KEY) !== '0')

defineExpose({
  dismissOverlay() {
    if (bridge?.recordingHotkeyAction.value) {
      bridge.cancelHotkeyRecording()
      return true
    }
    if (isExitDialogVisible.value) {
      isExitDialogVisible.value = false
      return true
    }
    return false
  }
})

// 监听 F11 状态变化，持久化 + 同步到共享配置与主进程
watch(
  isF11Enabled,
  (val) => {
    console.log('[Settings] F11 快捷键状态变更:', val)
    if (setup.draft.common.display.f11Enabled !== val) {
      setup.updateDisplayDraft({ f11Enabled: val })
    }
    try {
      localStorage.setItem(F11_STORAGE_KEY, val ? '1' : '0')
    } catch {
      /* ignore quota errors */
    }
    if (window.api?.setF11Shortcut) {
      window.api.setF11Shortcut(val)
    }
  },
  { immediate: true }
)

const showExitConfirmation = (): void => {
  isExitDialogVisible.value = true
}

const handleExitConfirm = (): void => {
  window.api.close()
  isExitDialogVisible.value = false
}

const handleExitCancel = (): void => {
  isExitDialogVisible.value = false
}
</script>

<style scoped>
.settings-root {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  background: linear-gradient(180deg, #0a0a0a 0%, #111 100%);
  color: #fff;
}

.settings-header {
  flex-shrink: 0;
  padding: 24px 48px 16px 48px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(0, 0, 0, 0.4);
  backdrop-filter: blur(10px);
}

.header-main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.header-actions {
  display: flex;
  gap: 10px;
}

.settings-subnav {
  display: flex;
  gap: 8px;
  margin-top: 16px;
  flex-wrap: wrap;
}

.subnav-btn {
  padding: 8px 14px;
  border-radius: 8px;
  border: 1px solid rgba(148, 184, 200, 0.2);
  background: rgba(255, 255, 255, 0.04);
  color: #b4cbd6;
  font-size: 13px;
  cursor: pointer;
}

.subnav-btn.active {
  background: rgba(59, 130, 246, 0.22);
  border-color: rgba(96, 165, 250, 0.65);
  color: #eff6ff;
}

.feedback-bar {
  margin-top: 12px;
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 12px;
}

.feedback-bar.ok {
  background: rgba(16, 185, 129, 0.14);
  border: 1px solid rgba(16, 185, 129, 0.35);
  color: #6ee7b7;
}

.feedback-bar.error {
  background: rgba(239, 68, 68, 0.14);
  border: 1px solid rgba(239, 68, 68, 0.35);
  color: #fca5a5;
}

.action-btn {
  padding: 8px 14px;
  border-radius: 8px;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}

.action-btn.primary {
  background: #2563eb;
  border: 1px solid #3b82f6;
  color: #fff;
}

.action-btn.secondary {
  background: rgba(255, 255, 255, 0.07);
  border: 1px solid rgba(255, 255, 255, 0.18);
  color: #e2edf2;
}

.action-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.settings-container {
  flex: 1;
  overflow-y: auto;
  padding: 24px 48px 48px 48px;
}

.settings-title {
  font-size: 24px;
  font-weight: 700;
  margin: 0 0 4px 0;
  color: #fff;
}

.settings-subtitle {
  font-size: 13px;
  color: rgba(255, 255, 255, 0.52);
  margin: 0;
}

.settings-section {
  padding: 22px;
  background: rgba(255, 255, 255, 0.02);
  border: 1px solid rgba(255, 255, 255, 0.07);
  border-radius: 14px;
  margin-bottom: 18px;
}

.section-header {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: 16px;
}

.section-icon {
  width: 40px;
  height: 40px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.section-icon.rule {
  background: rgba(59, 130, 246, 0.2);
  color: #60a5fa;
}

.section-icon.window {
  background: rgba(251, 191, 36, 0.2);
  color: #fbbf24;
}

.section-icon.info {
  background: rgba(99, 102, 241, 0.2);
  color: #818cf8;
}

.section-icon.danger {
  background: rgba(239, 68, 68, 0.2);
  color: #f87171;
}

.section-title {
  font-size: 16px;
  font-weight: 600;
  margin: 0;
  color: rgba(255, 255, 255, 0.95);
}

.section-title.danger {
  color: #f87171;
}

.section-desc {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.48);
  margin: 2px 0 0 0;
}

.control-row-grid {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.quick-action-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-top: 14px;
}

.zoom-control-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-top: 14px;
  padding: 14px 18px;
  border-radius: 10px;
  background: rgba(0, 0, 0, 0.22);
  border: 1px solid rgba(255, 255, 255, 0.06);
  flex-wrap: wrap;
}

.zoom-slider-group {
  display: flex;
  align-items: center;
  gap: 12px;
}

.hotkey-group {
  margin-bottom: 16px;
}

.hotkey-group-title {
  font-size: 13px;
  color: #93c5fd;
  margin: 0 0 8px 0;
}

.hotkey-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.hotkey-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-radius: 10px;
  background: rgba(0, 0, 0, 0.22);
  border: 1px solid rgba(255, 255, 255, 0.06);
}

.hotkey-btn {
  min-width: 112px;
  padding: 7px 12px;
  border-radius: 8px;
  border: 1px solid rgba(148, 184, 200, 0.3);
  background: rgba(15, 23, 35, 0.9);
  color: #e2edf2;
  font-size: 12px;
  font-family: var(--font-tech-mono);
  cursor: pointer;
}

.hotkey-btn.recording {
  border-color: #f59e0b;
  background: rgba(245, 158, 11, 0.16);
  color: #fde68a;
}

.advanced-udp-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
  margin-top: 16px;
}

.form-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.form-item label {
  font-size: 12px;
  color: #b4cbd6;
}

.form-item input,
.form-item select {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid rgba(148, 184, 200, 0.22);
  background: rgba(9, 14, 22, 0.9);
  color: #e2edf2;
  font-size: 13px;
}

.field-error {
  margin: 10px 0 0 0;
  font-size: 12px;
  color: #fca5a5;
}

.udp-runtime-inline {
  font-size: 12px;
  color: #93b5c4;
}

.rule-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
}

.rule-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding: 14px 16px;
  background: rgba(0, 0, 0, 0.25);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 10px;
  color: #fff;
  cursor: pointer;
  text-align: left;
}

.rule-card.active {
  background: rgba(59, 130, 246, 0.12);
  border-color: rgba(59, 130, 246, 0.55);
}

.rule-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: 8px;
}

.rule-card-title {
  font-size: 14px;
  font-weight: 600;
}

.rule-badge {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  color: rgba(255, 255, 255, 0.72);
}

.rule-badge.active {
  background: rgba(59, 130, 246, 0.25);
  color: #93c5fd;
}

.rule-card-meta {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.65);
}

.rule-meta-empty {
  color: #fbbf24;
}

.rule-status-banner {
  margin-top: 12px;
  padding: 10px 14px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.5;
}

.rule-status-banner.notice {
  background: rgba(59, 130, 246, 0.1);
  border: 1px solid rgba(59, 130, 246, 0.3);
  color: #93c5fd;
}

.toggle-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 18px;
  background: rgba(0, 0, 0, 0.2);
  border: 1px solid rgba(255, 255, 255, 0.06);
  border-radius: 10px;
}

.toggle-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.toggle-label {
  font-size: 14px;
  font-weight: 500;
  color: rgba(255, 255, 255, 0.9);
}

.toggle-desc {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.45);
}

.toggle-switch {
  position: relative;
  width: 48px;
  height: 26px;
  cursor: pointer;
}

.toggle-switch input {
  opacity: 0;
  width: 0;
  height: 0;
}

.toggle-slider {
  position: absolute;
  inset: 0;
  background: rgba(255, 255, 255, 0.1);
  border-radius: 13px;
  transition: all 0.2s;
}

.toggle-slider::before {
  content: '';
  position: absolute;
  width: 20px;
  height: 20px;
  left: 3px;
  bottom: 3px;
  background: white;
  border-radius: 50%;
  transition: all 0.2s;
}

.toggle-switch input:checked + .toggle-slider {
  background: linear-gradient(135deg, #3b82f6, #2563eb);
}

.toggle-switch input:checked + .toggle-slider::before {
  transform: translateX(22px);
}

.danger-zone {
  border-color: rgba(239, 68, 68, 0.18);
  background: rgba(239, 68, 68, 0.03);
}

.exit-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 12px 24px;
  border-radius: 10px;
  border: none;
  background: linear-gradient(135deg, #dc2626, #b91c1c);
  color: white;
  font-weight: 600;
  font-size: 14px;
  cursor: pointer;
}

@media (max-width: 900px) {
  .settings-header,
  .settings-container {
    padding-left: 24px;
    padding-right: 24px;
  }
}
</style>
