<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watchEffect } from 'vue'
import type { CrosshairConfig } from '@/ui/settings/CrosshairSettings.vue'
import type { useCockpitVideo } from '@/ui/cockpit/useCockpitVideo'
import { useFreshnessClock } from '@/telemetry/useFreshnessClock'
import { useTelemetryView } from '@/telemetry/useTelemetryView'
import { RING_RADIUS } from '@/config/defaults'

type CockpitVideoInstance = ReturnType<typeof useCockpitVideo>

const props = withDefaults(
  defineProps<{
    video: CockpitVideoInstance
    crosshairConfig: CrosshairConfig
    workbenchMode?: boolean
    isHudInteractive?: boolean
    zoomResetKeyLabel?: string
    hotkeyLabels?: {
      toggleSettings: string
      crosshairSettings: string
      ammoPurchase: string
      remoteAmmoPurchase: string
    }
  }>(),
  {
    workbenchMode: false,
    isHudInteractive: false,
    zoomResetKeyLabel: 'Del',
    hotkeyLabels: () => ({
      toggleSettings: 'P',
      crosshairSettings: 'F7',
      ammoPurchase: 'F8',
      remoteAmmoPurchase: 'H'
    })
  }
)

const emit = defineEmits<{
  (e: 'open-settings', step?: 'rule' | 'identity' | 'mqtt' | 'udp' | 'confirm'): void
}>()

const videoAreaEl = ref<HTMLElement | null>(null)
const videoEl = ref<HTMLVideoElement | null>(null)
const udpMjpegImageEl = ref<HTMLImageElement | null>(null)
const udpCanvasEl = ref<HTMLCanvasElement | null>(null)

function syncElementRefs(): void {
  props.video.bindElements({
    videoAreaEl: videoAreaEl.value,
    videoEl: videoEl.value,
    udpMjpegImageEl: udpMjpegImageEl.value,
    udpCanvasEl: udpCanvasEl.value
  })
}

watchEffect(
  () => {
    syncElementRefs()
  },
  { flush: 'post' }
)

onMounted(() => {
  syncElementRefs()
})

onUnmounted(() => {
  props.video.bindElements({
    videoAreaEl: null,
    videoEl: null,
    udpMjpegImageEl: null,
    udpCanvasEl: null
  })
})

const telemetry = useTelemetryView()
const HEALTH_STALE_MS = 3000
const healthFreshnessNow = useFreshnessClock()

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
  ) {
    return null
  }
  return (robot.currentHealth / robot.maxHealth) * 100
})

const lowHealthVignetteOpacity = computed(() => {
  const healthPercent = currentRobotHealthPercentage.value
  if (healthPercent === null) return 0
  if (healthPercent >= 50) {
    return 0
  } else if (healthPercent >= 25) {
    return ((50 - healthPercent) / 25) * 0.3
  } else {
    return 0.3 + ((25 - healthPercent) / 25) * 0.3
  }
})

const isLowHealthCritical = computed(
  () => currentRobotHealthPercentage.value !== null && currentRobotHealthPercentage.value < 25
)

const heatPercent = computed(() => {
  const robot = telemetry.getRobot(telemetry.currentRobotId)
  if (robot?.currentHeat === undefined || robot.maxHeat === undefined || robot.maxHeat <= 0) return 0
  return Math.max(0, Math.min(1, robot.currentHeat / robot.maxHeat))
})

const ringColor = computed(() => {
  const t = heatPercent.value
  const r = Math.round(34 + (239 - 34) * t)
  const g = Math.round(197 + (68 - 197) * t)
  const b = Math.round(94 + (68 - 94) * t)
  return `rgb(${r}, ${g}, ${b})`
})

const ringCircumference = 2 * Math.PI * RING_RADIUS

const showUdpWaitStats = computed(() => {
  const activeSource = props.video.activeVideoSource.value ?? props.video.videoSource.value
  return activeSource === 'udp' && props.video.udpStreamStatus.value === 'connected'
})
</script>

<template>
  <main
    ref="videoAreaEl"
    class="video-stream-area"
    :class="{ 'native-video': video.udpNativeActive.value }"
  >
    <video
      v-show="
        !video.udpDirectCanvasActive.value &&
        !video.udpBackendMjpegActive.value &&
        !video.udpNativeActive.value
      "
      ref="videoEl"
      class="video-stream"
      :style="{ transform: `scale(${video.videoZoom.value})` }"
      autoplay
      playsinline
      muted
    ></video>

    <img
      ref="udpMjpegImageEl"
      v-show="video.udpBackendMjpegActive.value"
      class="video-stream udp-mjpeg-stream"
      crossorigin="anonymous"
      :src="video.udpMjpegStreamUrl.value"
      :style="{ transform: `scale(${video.videoZoom.value})` }"
      decoding="async"
      alt=""
      @load="video.handleMjpegStreamLoad"
    />

    <!-- UDP 图传帧渲染 Canvas（直接显示，绕过 captureStream + <video>） -->
    <canvas
      ref="udpCanvasEl"
      :class="
        video.udpDirectCanvasActive.value && !video.udpBackendMjpegActive.value
          ? 'video-stream'
          : 'udp-canvas-hidden'
      "
      :style="
        video.udpDirectCanvasActive.value && !video.udpBackendMjpegActive.value
          ? { transform: `scale(${video.videoZoom.value})` }
          : undefined
      "
      :aria-hidden="!video.udpDirectCanvasActive.value || video.udpBackendMjpegActive.value"
    ></canvas>

    <!-- 缩放指示器 -->
    <Transition name="fade">
      <div v-if="video.isZoomed.value" class="zoom-indicator">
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
        <span class="zoom-value">{{ video.videoZoomText.value }}</span>
        <span class="zoom-hint">
          按 <kbd>{{ zoomResetKeyLabel }}</kbd> 恢复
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

    <slot />

    <div v-if="!video.wasConnected.value" class="cockpit-standby">
      <span class="standby-reticle">+</span>
      <h1>等待图传接入</h1>
      <p v-if="video.udpRuntimePhase.value === 'error'" role="alert">{{ video.udpLastError.value }}</p>
      <p v-else>{{ video.isConnecting.value ? video.videoStatus.value : '在连接向导中配置并启动 UDP 视频图传。' }}</p>
      <button :disabled="video.isConnecting.value" @click="emit('open-settings', 'udp')">
        {{ video.isConnecting.value ? '正在连接…' : '打开连接向导' }}
      </button>
    </div>
    <div
      v-else-if="video.udpRuntimePhase.value === 'stalled' || video.videoStatus.value"
      class="video-status-overlay"
      :class="{ 'video-alert': video.udpRuntimePhase.value === 'stalled' || video.udpRuntimePhase.value === 'error' }"
    >
      <strong v-if="video.udpRuntimePhase.value === 'stalled'" role="alert">
        图传中断 · 当前为旧画面，请检查连接向导第 4 步
      </strong>
      <template v-else>{{ video.videoStatus.value }}</template>
      <small v-if="showUdpWaitStats" class="udp-wait-stats">
        已接收 {{ ((video.udpStats.value.totalBytes ?? 0) / 1024 / 1024).toFixed(2) }} MB ·
        已输出 {{ video.udpStats.value.receivedFrames }} 帧 ·
        已丢弃 {{ video.udpStats.value.droppedFrames ?? 0 }} ·
        错误 {{ video.udpStats.value.errors ?? 0 }} ·
        {{ video.udpStats.value.decoderWaitingKeyframe ? '等待关键帧' : '未等待关键帧' }} ·
        解码器 {{ video.udpStats.value.decoderBackend ?? 'unknown' }} ·
        待解码 {{ video.udpStats.value.decodeQueueDepth ?? 0 }}
      </small>
    </div>

    <!-- 动态准星（带环形热量进度） -->
    <div
      v-if="video.wasConnected.value || props.workbenchMode || props.isHudInteractive"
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

    <div v-if="props.workbenchMode || props.isHudInteractive" class="hint">
      按 <kbd>{{ hotkeyLabels.toggleSettings }}</kbd> 打开设置 | 按
      <kbd>{{ hotkeyLabels.crosshairSettings }}</kbd> 准星设置 | 按
      <kbd>{{ hotkeyLabels.ammoPurchase }}</kbd> 弹丸购买 | 按
      <kbd>{{ hotkeyLabels.remoteAmmoPurchase }}</kbd> 远程补弹
    </div>
  </main>
</template>

<style scoped>
.video-stream-area {
  position: absolute;
  inset: 0;
  display: flex;
  justify-content: center;
  align-items: center;
  z-index: 1;
  background: #000;
  transform: translateZ(0);
  will-change: contents;
  contain: strict;
}

.video-stream-area.native-video {
  background: transparent;
}

.video-stream {
  width: 100%;
  height: 100%;
  object-fit: contain;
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

.udp-canvas-hidden {
  position: absolute;
  width: 0;
  height: 0;
  opacity: 0;
  pointer-events: none;
  visibility: hidden;
}

.cockpit-standby {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 14px;
  color: #a3c1cd;
  background: radial-gradient(ellipse at 50% 45%, #203740, #0b1820 65%);
}

.standby-reticle {
  display: grid;
  place-items: center;
  width: 70px;
  height: 70px;
  border: 1px solid #91b7c44d;
  border-radius: 50%;
  font: 34px var(--font-tech-mono);
  margin-bottom: 10px;
}

.cockpit-standby h1 {
  font-size: 26px;
  font-weight: 400;
  letter-spacing: 0.14em;
}

.cockpit-standby p {
  font-size: 12px;
  color: #8ba8b5;
  max-width: 70%;
  text-align: center;
}

.cockpit-standby button {
  padding: 10px 18px;
  border: 1px solid #b1dfe580;
  border-radius: 3px;
  background: #b1dfe5;
  color: #142a35;
  font-size: 12px;
  cursor: pointer;
}

.cockpit-standby button:hover:not(:disabled) {
  background: #d0f0f4;
}

.cockpit-standby button:focus-visible {
  outline: 2px solid #d0f0f4;
  outline-offset: 4px;
}

@media (max-width: 700px) {
  .cockpit-standby {
    padding-bottom: 160px;
  }
}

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

.low-health-vignette {
  position: absolute;
  inset: 0;
  z-index: 5;
  pointer-events: none;
  background: radial-gradient(
    ellipse at center,
    transparent 20%,
    rgba(139, 0, 0, calc(var(--vignette-opacity) * 0.4)) 50%,
    rgba(139, 0, 0, calc(var(--vignette-opacity) * 0.8)) 80%,
    rgba(139, 0, 0, var(--vignette-opacity)) 100%
  );
  transition: opacity 0.5s ease-in-out;
  transform: translateZ(0);
  will-change: opacity;
}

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

.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.5s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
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

.video-status-overlay.video-alert {
  z-index: 60;
  max-width: 85%;
  background: rgba(62, 19, 12, 0.95);
  border: 2px solid #ff9a66;
  color: #fff3e5;
  pointer-events: none;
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
</style>
