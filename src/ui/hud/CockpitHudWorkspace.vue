<script setup lang="ts">
import { ref, type Component } from 'vue'
import { storeToRefs } from 'pinia'
import HudPanel from '@/ui/hud/HudPanel.vue'
import RobotStateManager from '@/ui/cockpit/RobotStateManager.vue'
import VehicleAttitude from '@/ui/hud/widgets/VehicleAttitude.vue'
import PitchIndicator from '@/ui/hud/widgets/PitchIndicator.vue'
import WeaponStatus from '@/ui/hud/widgets/WeaponStatus.vue'
import HudContextMenu from '@/ui/hud/HudContextMenu.vue'
import ModuleStatus from '@/ui/hud/widgets/ModuleStatus.vue'
import DrawingLayer from '@/ui/hud/DrawingLayer.vue'
import PanelWidgetContainer from '@/ui/hud/PanelWidgetContainer.vue'
import MiniMap from '@/ui/hud/widgets/MiniMap.vue'
import MessageWindow from '@/ui/messages/MessageWindow.vue'
import MessageList from '@/ui/messages/MessageList.vue'
import ViewportFrame from '@/ui/hud/widgets/ViewportFrame.vue'
import VideoZoomStatus from '@/ui/hud/widgets/VideoZoomStatus.vue'
import { useDashboardStore } from '@/state'
import {
  MIN_ZOOM,
  MAX_ZOOM,
  ZOOM_STEP,
  normalizeVideoZoom
} from '@/ui/cockpit/useCockpitVideo'
import type {
  CockpitHudController,
  DrawingLayerHandle,
  PanelWidgetContainerHandle
} from '@/ui/hud/useCockpitHud'
import type { RobotConfigResult } from '@/config/robot-config'

withDefaults(
  defineProps<{
    hud: CockpitHudController
    videoZoom: number
    focusMode?: boolean
    workbenchMode?: boolean
    customHudMode?: boolean
  }>(),
  {
    focusMode: false,
    workbenchMode: false,
    customHudMode: false
  }
)

const emit = defineEmits<{
  (e: 'update:videoZoom', zoom: number): void
  (e: 'robot-config-loaded', config: RobotConfigResult | null): void
}>()

const store = useDashboardStore()
const { isHudInteractive, isDrawingMode, videoSize, selectedRobot } = storeToRefs(store)

// 车辆姿态数据（默认姿态与俯仰角展示）
const chassisYaw = ref(45)
const gimbalYaw = ref(90)
const gimbalPitch = ref(0)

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
</script>

<template>
  <!-- 全局绘图层（仅在绘图模式激活时接收鼠标事件） -->
  <DrawingLayer
    :ref="
      (el) => {
        hud.setDrawingLayerRef(
          el && typeof el !== 'string' ? (el as unknown as DrawingLayerHandle) : null
        )
      }
    "
    :visible="isDrawingMode"
    :video-size="videoSize"
    @close="store.setDrawingMode(false)"
  />

  <!-- HUD 层：默认不可交互（pointer-events: none），仅在编辑模式下接收鼠标事件 -->
  <div
    v-show="!isDrawingMode && !focusMode && (workbenchMode || isHudInteractive || customHudMode)"
    class="hud-layer"
    :class="{ interactive: isHudInteractive }"
    @contextmenu="hud.handleHudContextMenu"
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
    <template v-for="(template, id) in hud.hudTemplatesStore.templates" :key="id">
      <HudPanel
        v-if="hud.panelVisibility[template.title]"
        :title="template.title"
        :team="store.selectedTeam || 'red'"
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
        @panel-context-menu="hud.handlePanelContextMenu"
      >
        <template v-if="template.content?.component && componentMap[template.content.component]">
          <!-- VehicleAttitude 特殊处理 -->
          <VehicleAttitude
            v-if="template.content.component === 'VehicleAttitude'"
            :chassis-yaw="chassisYaw"
            :gimbal-yaw="gimbalYaw"
            :team="store.selectedTeam || 'red'"
            v-bind="template.content.props"
          />
          <!-- PitchIndicator 特殊处理 -->
          <PitchIndicator
            v-else-if="template.content.component === 'PitchIndicator'"
            :pitch="gimbalPitch"
            v-bind="template.content.props"
          />
          <!-- WeaponStatus 特殊处理 -->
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
            v-bind="template.content.props"
            @update:zoom="emit('update:videoZoom', normalizeVideoZoom($event))"
          />
          <!-- RobotStateManager 特殊处理 -->
          <RobotStateManager
            v-else-if="template.content.component === 'RobotStateManager'"
            :robot-name="selectedRobot"
            :team="store.selectedTeam || 'red'"
            v-bind="template.content.props"
            @config-loaded="emit('robot-config-loaded', $event)"
          />
          <!-- ModuleStatus 和其他通用组件 -->
          <component
            v-else
            :is="componentMap[template.content.component]"
            v-bind="template.content.props"
            :team="store.selectedTeam || 'red'"
          />
        </template>
        <template v-else>
          <!-- 自定义面板：使用 PanelWidgetContainer 管理窗口内组件 -->
          <PanelWidgetContainer
            :ref="
              (el) => {
                hud.setPanelContainerRef(
                  template.title,
                  el && typeof el !== 'string'
                    ? (el as unknown as PanelWidgetContainerHandle)
                    : null
                )
              }
            "
            :panel-id="id"
            :editable="isHudInteractive"
            @widgets-updated="hud.handleWidgetsUpdated(template.title)"
          />
        </template>
      </HudPanel>
    </template>

    <!-- HUD 上下文菜单 -->
    <HudContextMenu
      :visible="hud.contextMenu.value.visible"
      :x="hud.contextMenu.value.x"
      :y="hud.contextMenu.value.y"
      :type="hud.contextMenu.value.type"
      :target="hud.contextMenu.value.target"
      :panels="hud.panelVisibility"
      @close="hud.closeContextMenu"
      @create-widget="hud.handleCreateWidget"
      @edit-panel="hud.handleEditPanel"
      @toggle-panel="hud.handleTogglePanel"
      @delete-panel="hud.handleDeletePanel"
      @add-custom-panel="hud.handleAddCustomPanel"
      @manage-components="hud.handleManageComponents"
      @create-graphic="hud.handleCreateGraphic"
      @rename-panel="hud.handleRenamePanel"
      @toggle-drawing-mode="hud.handleToggleDrawingMode"
      @place-graphic-template="hud.handlePlaceGraphicTemplate"
    />

    <!-- 消息通知窗口 -->
    <MessageWindow />
  </div>

  <!-- 重命名模态框 -->
  <Transition name="modal-fade">
    <div
      v-if="hud.renameModal.visible"
      class="modal-backdrop"
      @click="hud.renameModal.visible = false"
    >
      <div class="modal-content rename-modal" @click.stop>
        <div class="settings-header">
          <h3>重命名窗口</h3>
        </div>
        <div class="rename-body">
          <input
            v-model="hud.renameModal.newTitle"
            type="text"
            class="rename-input"
            placeholder="输入新名称"
            @keyup.enter="hud.confirmRename"
            @keydown.esc="hud.renameModal.visible = false"
          />
          <div class="rename-actions">
            <button class="btn-secondary" @click="hud.renameModal.visible = false">取消</button>
            <button class="btn-primary" @click="hud.confirmRename">确定</button>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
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

/* HUD 内的面板仅在交互模式下接收事件 */
.hud-layer.interactive :deep(.hud) {
  pointer-events: auto;
}

/* HUD 编辑模式指示器 */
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

.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.5s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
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
</style>
