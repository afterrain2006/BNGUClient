<template>
  <div class="robo-mode-settings">
    <!-- 1. 操控位置（实际连接与操控身份） -->
    <div class="setting-section operator-position-section">
      <div class="section-header-row">
        <div class="section-header">
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path d="M12 2L2 7l10 5 10-5-10-5z"></path>
            <path d="M2 17l10 5 10-5"></path>
            <path d="M2 12l10 5 10-5"></path>
          </svg>
          <span>操控位置</span>
        </div>
        <span class="rule-pill">{{ activeRule.label }}</span>
      </div>

      <!-- 第一步：选择红方或蓝方 -->
      <div class="performance-group">
        <label class="group-label">1. 选择阵营</label>
        <div class="team-buttons">
          <button
            type="button"
            class="team-btn red"
            :class="{ active: currentTeam === 'red' }"
            @click="handleSelectTeam('red')"
          >
            红方 (Red)
          </button>
          <button
            type="button"
            class="team-btn blue"
            :class="{ active: currentTeam === 'blue' }"
            @click="handleSelectTeam('blue')"
          >
            蓝方 (Blue)
          </button>
        </div>
      </div>

      <!-- 第二步：选择当前规则支持的岗位 -->
      <div class="performance-group">
        <label class="group-label">2. 选择操控岗位（{{ activeRule.label }}）</label>
        <div class="role-grid">
          <button
            v-for="slot in activeRule.operatorRoleSlots"
            :key="slot.roleKey"
            type="button"
            class="role-btn"
            :class="{
              active:
                activeOperatorPosition?.team === currentTeam &&
                activeOperatorPosition?.roleKey === slot.roleKey,
              disabled: !slot.connectable
            }"
            :disabled="!slot.connectable"
            :title="slot.pendingReason || slot.roleLabel"
            @click="handleSelectRole(slot.roleKey)"
          >
            <div class="role-btn-main">
              <span class="role-name">{{ slot.roleLabel }}</span>
              <span v-if="slot.connectable" class="role-id">
                ID {{ currentTeam === 'red' ? slot.redRobotId : slot.blueRobotId }}
              </span>
              <span v-else class="role-pending-badge">待验证</span>
            </div>
            <span v-if="slot.pendingReason" class="role-pending-desc">
              {{ slot.pendingReason }}
            </span>
          </button>
        </div>
      </div>

      <!-- 操控位置状态与自动映射的机器人 ID -->
      <div v-if="activeOperatorPosition" class="position-summary ok">
        <div class="summary-row">
          <span class="summary-label">已选操控位置：</span>
          <strong class="summary-value">{{ activeOperatorPosition.displayLabel }}</strong>
        </div>
        <div class="summary-row">
          <span class="summary-label">连接机器人 ID (Client ID)：</span>
          <code class="summary-code">{{ activeOperatorPosition.clientId }}</code>
          <span class="summary-tag">自动填写</span>
        </div>
      </div>
      <div v-else class="position-summary warning">
        <span>
          尚未选择有效操控位置：请先选红方或蓝方，再点击上方岗位，系统将按官方协议自动填写连接机器人 ID。
        </span>
      </div>
    </div>

    <!-- 2. 查看机器人（独立于操控位置） -->
    <div class="setting-section view-robot-section">
      <div class="section-header-row">
        <div class="section-header">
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
          <span>查看机器人</span>
        </div>
        <span class="independent-tag">独立于操控位置</span>
      </div>
      <div class="robot-selector">
        <select v-model="selectedRobotType" class="robot-select">
          <option v-for="robot in effectiveViewRobotOptions" :key="robot.value" :value="robot.value">
            {{ robot.label }}
          </option>
        </select>
      </div>
      <div class="view-robot-hint">
        切换「查看机器人」仅改变界面状态查看对象，不会改变实际连接和操控的机器人。
      </div>
    </div>

    <!-- 3. 性能模式选择 -->
    <div v-if="showPerformanceSettings" class="setting-section performance-section">
      <div class="section-header">
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon>
        </svg>
        <span>性能模式（{{ activeRule.label }}）</span>
      </div>

      <!-- RMUC 2027 1号重装性能指令待验证提示 -->
      <template v-if="isRm2027 && isHeavy">
        <div class="pending-command-notice">
          RMUC 2027 1 号重装的性能体系与哨兵控制模式在官方选手端的操作权限待实机核实，当前禁用发送入口。
        </div>
      </template>

      <!-- RMUC 2026 英雄: 整车模式选择 -->
      <template v-else-if="!isRm2027 && isHero">
        <div class="performance-group">
          <label class="group-label">整车模式</label>
          <div class="mode-buttons hero-mode-buttons">
            <button
              v-for="mode in heroModes"
              :key="mode.value"
              type="button"
              class="mode-btn hero-btn"
              :class="{ active: performanceSelection.shooter === mode.value }"
              @click="setHeroMode(mode.value)"
            >
              <span class="mode-icon">{{ mode.icon }}</span>
              <span class="mode-label">{{ mode.label }}</span>
            </button>
          </div>
          <div class="mode-hint">整车模式将同步设置发射和底盘系统</div>
        </div>

        <button type="button" class="send-btn" :disabled="isSending" @click="sendPerformanceCommand">
          <span v-if="isSending" class="loading-spinner"></span>
          {{ isSending ? '发送中...' : '发送指令' }}
        </button>
      </template>

      <!-- 步兵: 分离的发射/底盘选择 -->
      <template v-else>
        <!-- 发射机构 -->
        <div class="performance-group">
          <label class="group-label">发射机构</label>
          <div class="mode-buttons">
            <button
              v-for="mode in shooterModes"
              :key="mode.value"
              type="button"
              class="mode-btn"
              :class="{ active: performanceSelection.shooter === mode.value }"
              @click="setShooterMode(mode.value)"
            >
              {{ mode.label }}
            </button>
          </div>
        </div>

        <!-- 底盘系统 -->
        <div class="performance-group">
          <label class="group-label">底盘系统</label>
          <div class="mode-buttons">
            <button
              v-for="mode in chassisModes"
              :key="mode.value"
              type="button"
              class="mode-btn"
              :class="{ active: performanceSelection.chassis === mode.value }"
              @click="setChassisMode(mode.value)"
            >
              {{ mode.label }}
            </button>
          </div>
        </div>

        <!-- 发送按钮 -->
        <button type="button" class="send-btn" :disabled="isSending" @click="sendPerformanceCommand">
          <svg
            v-if="!isSending"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <line x1="22" y1="2" x2="11" y2="13"></line>
            <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
          </svg>
          <span v-if="isSending" class="loading-spinner"></span>
          {{ isSending ? '发送中...' : '发送指令' }}
        </button>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import type { Team } from '@core/models/match/MatchState'
import {
  competitionRuleManager,
  type OperatorPositionRecord
} from '@/app/competitionRules'

// ==================== Props ====================
interface Props {
  robotOptions?: Array<{ value: string; label: string }>
  modelValue?: string
}

const props = withDefaults(defineProps<Props>(), {
  robotOptions: () => [],
  modelValue: ''
})

// ==================== Emits ====================
const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'robot-change', value: string): void
  (e: 'operator-position-change', position: OperatorPositionRecord): void
}>()

// ==================== 规则与操控位置状态 ====================
const activeRule = computed(() => competitionRuleManager.activeRule.value)
const isRm2027 = computed(() => activeRule.value.id === 'rm2027')
const activeOperatorPosition = computed(() => competitionRuleManager.activeOperatorPosition.value)
const currentTeam = computed<Team>(() =>
  activeOperatorPosition.value?.team ?? competitionRuleManager.activeDraftTeam.value
)

const handleSelectTeam = (team: Team): void => {
  competitionRuleManager.setDraftTeam(team)
  if (activeOperatorPosition.value && activeOperatorPosition.value.team !== team) {
    const updated = competitionRuleManager.selectOperatorPosition(
      team,
      activeOperatorPosition.value.roleKey
    )
    emit('operator-position-change', updated)
  }
}

const handleSelectRole = (roleKey: string): void => {
  const updated = competitionRuleManager.selectOperatorPosition(currentTeam.value, roleKey)
  emit('operator-position-change', updated)
}

// ==================== 查看机器人状态（独立于操控位置） ====================
const selectedRobotType = ref(props.modelValue)
const isSending = ref(false)

const effectiveViewRobotOptions = computed<Array<{ value: string; label: string }>>(() => {
  const ruleRobots = activeRule.value.viewableRobots.map(item => ({
    value: item.name,
    label: `${item.name} (ID ${item.id})`
  }))
  if (ruleRobots.length > 0) {
    return ruleRobots
  }
  return props.robotOptions
})

const performanceSelection = ref({
  shooter: 1, // 默认冷却优先
  chassis: 1 // 默认血量优先
})

// ==================== 计算属性 ====================
const operatorOrViewedType = computed(() => {
  if (activeOperatorPosition.value) {
    return activeOperatorPosition.value.robotType
  }
  const robotName = selectedRobotType.value.toLowerCase()
  if (robotName.includes('重装') || robotName.includes('heavy')) return 'heavy'
  if (robotName.includes('英雄') || robotName.includes('hero')) return 'hero'
  if (robotName.includes('步兵') || robotName.includes('infantry')) return 'infantry'
  return ''
})

const isHeavy = computed(() => operatorOrViewedType.value === 'heavy')
const isHero = computed(() => operatorOrViewedType.value === 'hero')
const isInfantry = computed(() => operatorOrViewedType.value === 'infantry')

const showPerformanceSettings = computed(() => {
  if (isRm2027.value) {
    return isInfantry.value || isHeavy.value
  }
  return isHero.value || isInfantry.value
})

/** 2026 英雄整车模式选项 (近战/远程) */
const heroModes = computed(() => [
  { value: 3, label: '近战优先', icon: '⚔️' },
  { value: 4, label: '远程优先', icon: '🎯' }
])

/** 步兵发射机构模式选项 (爆发/冷却) */
const shooterModes = computed(() => [
  { value: 2, label: '爆发优先' },
  { value: 1, label: '冷却优先' }
])

/** 步兵底盘系统模式选项 (功率/血量) */
const chassisModes = computed(() => [
  { value: 2, label: '功率优先' },
  { value: 1, label: '血量优先' }
])

// ==================== 监听 ====================
watch(
  effectiveViewRobotOptions,
  (options) => {
    if (options.length === 0) return
    if (!options.some(opt => opt.value === selectedRobotType.value)) {
      selectedRobotType.value = options[0].value
    }
  },
  { immediate: true }
)

watch(selectedRobotType, (newValue) => {
  if (!newValue) return
  emit('update:modelValue', newValue)
  emit('robot-change', newValue)
})

watch(
  [isRm2027, isHero],
  () => {
    if (!isRm2027.value && isHero.value) {
      performanceSelection.value = { shooter: 3, chassis: 3 }
    } else {
      performanceSelection.value = { shooter: 1, chassis: 1 }
    }
  },
  { immediate: true }
)

watch(
  () => props.modelValue,
  (newValue) => {
    if (newValue && newValue !== selectedRobotType.value) {
      selectedRobotType.value = newValue
    }
  }
)

// ==================== 方法 ====================
const setHeroMode = (mode: number): void => {
  performanceSelection.value.shooter = mode
  performanceSelection.value.chassis = mode
}

const setShooterMode = (mode: number): void => {
  performanceSelection.value.shooter = mode
}

const setChassisMode = (mode: number): void => {
  performanceSelection.value.chassis = mode
}

const sendPerformanceCommand = async (): Promise<void> => {
  if (isSending.value) return
  if (isRm2027.value && isHeavy.value) return

  isSending.value = true

  try {
    console.log('[RoboModeSettings] 发送性能指令:', performanceSelection.value)

    if (window.api?.mqtt?.publish) {
      await window.api.mqtt.publish({
        topic: 'RobotPerformanceSelectionCommand',
        messageType: 'RobotPerformanceSelectionCommand',
        payload: {
          shooter: performanceSelection.value.shooter,
          chassis: performanceSelection.value.chassis
        }
      })
      console.log('[RoboModeSettings] 指令发送成功')
    } else {
      console.warn('[RoboModeSettings] MQTT 未连接，无法发送指令')
    }
  } catch (error) {
    console.error('[RoboModeSettings] 发送失败:', error)
  } finally {
    isSending.value = false
  }
}
</script>

<style scoped>
.robo-mode-settings {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 14px;
  background: rgba(0, 0, 0, 0.3);
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.08);
}

.setting-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.view-robot-section,
.performance-section {
  padding-top: 12px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}

.section-header-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.section-header {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: #e2e8f0;
}

.section-header svg {
  color: #60a5fa;
}

.rule-pill {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(59, 130, 246, 0.2);
  color: #93c5fd;
  border: 1px solid rgba(59, 130, 246, 0.35);
}

.independent-tag {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.07);
  color: #94a3b8;
}

.team-buttons {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.team-btn {
  padding: 8px 12px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(0, 0, 0, 0.35);
  color: #cbd5e1;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.2s;
}

.team-btn.red.active {
  background: rgba(239, 68, 68, 0.22);
  border-color: #f87171;
  color: #fecaca;
}

.team-btn.blue.active {
  background: rgba(59, 130, 246, 0.22);
  border-color: #60a5fa;
  color: #bfdbfe;
}

.role-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(145px, 1fr));
  gap: 8px;
}

.role-btn {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: 10px 12px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(0, 0, 0, 0.35);
  color: #e2e8f0;
  cursor: pointer;
  text-align: left;
  transition: all 0.2s;
}

.role-btn:hover:not(:disabled) {
  border-color: rgba(96, 165, 250, 0.45);
  background: rgba(96, 165, 250, 0.08);
}

.role-btn.active {
  background: rgba(59, 130, 246, 0.22);
  border-color: #60a5fa;
  box-shadow: 0 0 0 1px rgba(96, 165, 250, 0.25);
}

.role-btn.disabled,
.role-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
  border-style: dashed;
}

.role-btn-main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: 6px;
}

.role-name {
  font-size: 13px;
  font-weight: 600;
}

.role-id {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.08);
  color: #cbd5e1;
}

.role-pending-badge {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(245, 158, 11, 0.2);
  color: #fcd34d;
}

.role-pending-desc {
  font-size: 11px;
  color: #94a3b8;
  line-height: 1.35;
}

.position-summary {
  padding: 10px 12px;
  border-radius: 6px;
  font-size: 12px;
  line-height: 1.5;
}

.position-summary.ok {
  background: rgba(16, 185, 129, 0.1);
  border: 1px solid rgba(16, 185, 129, 0.3);
  color: #a7f3d0;
}

.position-summary.warning {
  background: rgba(245, 158, 11, 0.12);
  border: 1px solid rgba(245, 158, 11, 0.35);
  color: #fde68a;
}

.summary-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.summary-label {
  color: rgba(255, 255, 255, 0.7);
}

.summary-value {
  color: #fff;
}

.summary-code {
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.35);
  color: #6ee7b7;
  font-family: monospace;
}

.summary-tag {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(16, 185, 129, 0.2);
  color: #6ee7b7;
}

.robot-selector {
  width: 100%;
}

.robot-select {
  width: 100%;
  padding: 8px 12px;
  background: rgba(0, 0, 0, 0.4);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 6px;
  color: #e2e8f0;
  font-size: 13px;
  cursor: pointer;
  transition: all 0.2s;
}

.robot-select:hover {
  border-color: rgba(96, 165, 250, 0.4);
}

.robot-select:focus {
  outline: none;
  border-color: #60a5fa;
  box-shadow: 0 0 0 2px rgba(96, 165, 250, 0.2);
}

.robot-select option {
  background: #1e293b;
  color: #e2e8f0;
}

.view-robot-hint {
  font-size: 11px;
  color: #94a3b8;
}

.pending-command-notice {
  padding: 10px 12px;
  border-radius: 6px;
  background: rgba(245, 158, 11, 0.12);
  border: 1px solid rgba(245, 158, 11, 0.3);
  color: #fde68a;
  font-size: 12px;
  line-height: 1.45;
}

.performance-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.group-label {
  font-size: 12px;
  color: #94a3b8;
  font-weight: 500;
}

.mode-buttons {
  display: flex;
  gap: 6px;
}

.mode-btn {
  flex: 1;
  padding: 6px 10px;
  background: rgba(0, 0, 0, 0.3);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 4px;
  color: #94a3b8;
  font-size: 12px;
  cursor: pointer;
  transition: all 0.2s;
}

.mode-btn:hover {
  background: rgba(96, 165, 250, 0.1);
  border-color: rgba(96, 165, 250, 0.3);
  color: #e2e8f0;
}

.mode-btn.active {
  background: rgba(96, 165, 250, 0.2);
  border-color: #60a5fa;
  color: #60a5fa;
  font-weight: 500;
}

.hero-mode-buttons {
  gap: 10px;
}

.hero-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 12px 16px;
  min-height: 60px;
}

.hero-btn .mode-icon {
  font-size: 20px;
}

.hero-btn .mode-label {
  font-size: 12px;
}

.hero-btn.active {
  background: linear-gradient(135deg, rgba(96, 165, 250, 0.25) 0%, rgba(59, 130, 246, 0.25) 100%);
  border-color: #60a5fa;
  box-shadow: 0 0 12px rgba(96, 165, 250, 0.3);
}

.mode-hint {
  font-size: 11px;
  color: #64748b;
  text-align: center;
  margin-top: 4px;
}

.send-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  margin-top: 8px;
  padding: 8px 16px;
  background: linear-gradient(135deg, #3b82f6 0%, #2563eb 100%);
  border: none;
  border-radius: 6px;
  color: #fff;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s;
}

.send-btn:hover:not(:disabled) {
  background: linear-gradient(135deg, #60a5fa 0%, #3b82f6 100%);
  transform: translateY(-1px);
  box-shadow: 0 4px 12px rgba(59, 130, 246, 0.3);
}

.send-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.loading-spinner {
  width: 14px;
  height: 14px;
  border: 2px solid rgba(255, 255, 255, 0.3);
  border-top-color: #fff;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
