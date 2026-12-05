import {
  computed,
  ref,
  watch,
  type ComputedRef,
  type Ref
} from 'vue'
import { storeToRefs } from 'pinia'
import { neutralOperatorInput, type OperatorInput } from '@core/contracts/OperatorInput'
import { createClientControlOutput } from '@/app/clientControlOutput'
import { competitionRuleManager } from '@/app/competitionRules'
import { mqttSessionController } from '@/app/mqttSessionLifecycle'
import { useDashboardStore } from '@/state'
import { useConnectionStore } from '@/state/telemetry/connectionStore'

export const GLOBAL_HOTKEY_STORAGE_KEY = 'bnguclient.dashboard.globalHotkeys'
export const LEGACY_VIDEO_ZOOM_HOTKEY_STORAGE_KEY = 'bnguclient.dashboard.videoZoomHotkeys'

export type GlobalHotkeyAction =
  | 'toggleSettings'
  | 'exitHudEdit'
  | 'crosshairSettings'
  | 'ammoPurchase'
  | 'remoteAmmoPurchase'
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomReset'

export type GlobalHotkeys = Record<GlobalHotkeyAction, string>

export const DEFAULT_GLOBAL_HOTKEYS: GlobalHotkeys = {
  toggleSettings: 'KeyP',
  exitHudEdit: 'Escape',
  crosshairSettings: 'F7',
  ammoPurchase: 'F8',
  remoteAmmoPurchase: 'KeyH',
  zoomIn: 'Equal',
  zoomOut: 'Minus',
  zoomReset: 'Delete'
}

export const LEGACY_DEFAULT_ROBOT_CONFLICT_HOTKEYS: Partial<GlobalHotkeys> = {
  crosshairSettings: 'KeyE',
  ammoPurchase: 'KeyB'
}

export const ROBOT_CONTROL_KEY_LABELS: Record<string, string> = {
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

export const GLOBAL_HOTKEY_GROUPS: Array<{
  title: string
  actions: Array<{ action: GlobalHotkeyAction; label: string; description: string }>
}> = [
  {
    title: '界面',
    actions: [
      { action: 'toggleSettings', label: '连接向导', description: '打开或关闭连接配置向导（默认 P 键）' },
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

export function normalizeGlobalHotkeys(value: unknown): GlobalHotkeys {
  const source = value && typeof value === 'object' ? (value as Partial<GlobalHotkeys>) : {}
  const normalizedSource = { ...source }
  ;(
    Object.entries(LEGACY_DEFAULT_ROBOT_CONFLICT_HOTKEYS) as Array<[GlobalHotkeyAction, string]>
  ).forEach(([action, legacyCode]) => {
    if (normalizedSource[action] === legacyCode) {
      delete normalizedSource[action]
    }
  })

  return {
    ...DEFAULT_GLOBAL_HOTKEYS,
    ...Object.fromEntries(
      Object.entries(normalizedSource).filter(
        ([, code]) => typeof code === 'string' && code.length > 0
      )
    )
  }
}

export function loadSavedGlobalHotkeys(): GlobalHotkeys {
  try {
    const saved = globalThis.window?.localStorage?.getItem(GLOBAL_HOTKEY_STORAGE_KEY)
    if (saved) return normalizeGlobalHotkeys(JSON.parse(saved))

    const legacyZoom = globalThis.window?.localStorage?.getItem(
      LEGACY_VIDEO_ZOOM_HOTKEY_STORAGE_KEY
    )
    if (legacyZoom) {
      const legacy = JSON.parse(legacyZoom) as Partial<
        Record<'zoomIn' | 'zoomOut' | 'reset', string>
      >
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

export function saveGlobalHotkeys(value: GlobalHotkeys): void {
  try {
    globalThis.window?.localStorage?.setItem(
      GLOBAL_HOTKEY_STORAGE_KEY,
      JSON.stringify(normalizeGlobalHotkeys(value))
    )
  } catch (error) {
    console.warn('[CockpitInput] Failed to save global hotkeys:', error)
  }
}

export function formatHotkey(code: string): string {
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

export type CockpitFocusOwner =
  | 'workspace-menu'
  | 'hotkey-recording'
  | 'cockpit-dialog'
  | 'hud-edit'
  | 'cockpit-control'

export interface UseCockpitInputOptions {
  interactionBlocked: Ref<boolean> | ComputedRef<boolean>
  workbenchMode: Ref<boolean> | ComputedRef<boolean>
  isRenameModalVisible: Ref<boolean> | ComputedRef<boolean>
  isContextMenuVisible: Ref<boolean> | ComputedRef<boolean>
  isAssemblyMenuOpen: Ref<boolean> | ComputedRef<boolean>
  isDartTargeting: Ref<boolean> | ComputedRef<boolean>
  dismissRenameModal: () => boolean
  dismissContextMenu: () => boolean
  dismissRobotActionOverlay: () => boolean
  exitCapture: () => void
  onZoomIn: () => void
  onZoomOut: () => void
  onZoomReset: () => boolean
  onToggleSettings?: () => void
  controlOutput?: ReturnType<typeof createClientControlOutput>
  sessionController?: typeof mqttSessionController
  ruleManager?: typeof competitionRuleManager
}

export function useCockpitInput(options: UseCockpitInputOptions) {
  const store = useDashboardStore()
  const connectionStore = useConnectionStore()
  const {
    isSettingsVisible,
    isCrosshairSettingsVisible,
    isAmmoPurchaseVisible,
    isRemoteAmmoPurchaseVisible,
    activeTab,
    isHudInteractive,
    isDrawingMode
  } = storeToRefs(store)

  const controlArmed = ref(false)
  const isMouseCaptured = ref(false)
  const globalHotkeys = ref<GlobalHotkeys>(loadSavedGlobalHotkeys())
  const recordingHotkeyAction = ref<GlobalHotkeyAction | null>(null)

  watch(
    globalHotkeys,
    (value) => {
      saveGlobalHotkeys(value)
    },
    { deep: true, immediate: true }
  )

  const viewportHotkeyLabels = computed(() => ({
    toggleSettings: formatHotkey(globalHotkeys.value.toggleSettings),
    crosshairSettings: formatHotkey(globalHotkeys.value.crosshairSettings),
    ammoPurchase: formatHotkey(globalHotkeys.value.ammoPurchase),
    remoteAmmoPurchase: formatHotkey(globalHotkeys.value.remoteAmmoPurchase)
  }))

  // ==================== 集中式焦点与输入接管规则 ====================
  // 优先级：
  // 1. workspace-menu: App.vue 顶层 Esc 菜单打开
  // 2. hotkey-recording: 设置弹窗内正在录制快捷键
  // 3. cockpit-dialog: 驾驶舱弹窗/子菜单（设置、准星、购弹、远程补弹、HUD重命名/右键菜单、工程装配/飞镖瞄准）
  // 4. hud-edit: HUD 面板编辑、工作台或绘图模式
  // 5. cockpit-control: 驾驶舱画面可接收操控与快捷键
  const isCockpitModalOrPopupOpen = computed(() =>
    Boolean(
      isSettingsVisible.value ||
        isCrosshairSettingsVisible.value ||
        isAmmoPurchaseVisible.value ||
        isRemoteAmmoPurchaseVisible.value ||
        options.isRenameModalVisible.value ||
        options.isContextMenuVisible.value ||
        options.isAssemblyMenuOpen.value ||
        options.isDartTargeting.value
    )
  )

  const isHudEditLayerActive = computed(() =>
    Boolean(options.workbenchMode.value || isHudInteractive.value || isDrawingMode.value)
  )

  const activeFocusOwner = computed<CockpitFocusOwner>(() => {
    if (options.interactionBlocked.value) return 'workspace-menu'
    if (recordingHotkeyAction.value !== null) return 'hotkey-recording'
    if (isCockpitModalOrPopupOpen.value) return 'cockpit-dialog'
    if (isHudEditLayerActive.value) return 'hud-edit'
    return 'cockpit-control'
  })

  /**
   * 是否有任何菜单或弹窗阻断操控捕获
   */
  const isAnyMenuOpen = computed(() =>
    Boolean(
      options.interactionBlocked.value ||
        recordingHotkeyAction.value !== null ||
        isCockpitModalOrPopupOpen.value
    )
  )

  /**
   * 驾驶舱键鼠操控是否允许激活（必须处于 cockpit-control 焦点层、已手动启用且 MQTT 已连接）
   */
  const isRoboControlEnabled = computed(
    () =>
      activeFocusOwner.value === 'cockpit-control' &&
      controlArmed.value &&
      !isAnyMenuOpen.value &&
      connectionStore.connected &&
      !isDrawingMode.value
  )

  /**
   * 底部“启用键鼠控制”提示栏可见性
   */
  const isControlBarVisible = computed(
    () =>
      !options.interactionBlocked.value &&
      !isAnyMenuOpen.value &&
      !isHudInteractive.value &&
      !isDrawingMode.value
  )

  /**
   * K / F 机器人特殊操作组件是否允许接收键盘输入
   */
  const isRobotActionHintEnabled = computed(
    () =>
      !options.interactionBlocked.value &&
      recordingHotkeyAction.value === null &&
      connectionStore.connected &&
      !isSettingsVisible.value &&
      !isCrosshairSettingsVisible.value &&
      !isAmmoPurchaseVisible.value &&
      !isRemoteAmmoPurchaseVisible.value &&
      !options.isRenameModalVisible.value &&
      !isHudInteractive.value &&
      !isDrawingMode.value &&
      (controlArmed.value ||
        Boolean(options.isAssemblyMenuOpen.value) ||
        Boolean(options.isDartTargeting.value))
  )

  // ==================== 控制输出与会话生命周期绑定 ====================
  const sessionController = options.sessionController ?? mqttSessionController
  const ruleManager = options.ruleManager ?? competitionRuleManager
  const controlOutput =
    options.controlOutput ??
    createClientControlOutput(undefined, {
      sessionController,
      ruleManager
    })

  const controlConnectionIdentity = computed<string | null>(() => {
    const sessionState = sessionController.state
    const stamp = sessionState.connectionStamp
    const clientId = sessionState.activeClientId
    if (
      !connectionStore.connected ||
      !sessionState.connected ||
      sessionState.teardownInProgress ||
      !clientId ||
      connectionStore.activeClientId !== clientId ||
      !stamp
    ) {
      return null
    }
    return `${ruleManager.state.sessionEpoch}:${ruleManager.state.activeRuleId}:${clientId}:${stamp.sessionId}:${stamp.connectionRevision}`
  })

  const stopControlConnectionWatch = watch(
    controlConnectionIdentity,
    (identity) => controlOutput.sender.setConnection(identity),
    { immediate: true, flush: 'sync' }
  )

  let releasingLocally = false
  let neutralDispatchedInRelease = false

  function sendNeutralControlFrame(): void {
    neutralDispatchedInRelease = true
    controlOutput.sender.send(neutralOperatorInput(), {
      force: true,
      cancelInFlight: true
    })
  }

  function exitControlMode(wasActive: boolean): void {
    controlArmed.value = false
    neutralDispatchedInRelease = false
    options.exitCapture()
    if (wasActive && !neutralDispatchedInRelease) {
      sendNeutralControlFrame()
    }
  }

  function armControl(): boolean {
    if (activeFocusOwner.value !== 'cockpit-control') {
      controlArmed.value = false
      return false
    }
    controlArmed.value = sessionController.armControl()
    return controlArmed.value
  }

  function releaseControl(): void {
    const wasActive = controlArmed.value || isMouseCaptured.value
    controlArmed.value = false
    if (sessionController.state.controlArmed) {
      releasingLocally = true
      try {
        sessionController.releaseControl()
      } finally {
        releasingLocally = false
      }
    }
    exitControlMode(wasActive)
  }

  function openSettings(tab: 'video' | 'network' | 'robot' | 'display' | 'hotkeys' = 'network'): void {
    releaseControl()
    activeTab.value = tab
    isSettingsVisible.value = true
  }

  const stopSessionReleaseControlSub = sessionController.onReleaseControl(() => {
    if (releasingLocally) return
    const wasActive = controlArmed.value || isMouseCaptured.value
    exitControlMode(wasActive)
  })

  // 打开菜单、进入编辑、录制快捷键、断线或切换操控位时立即退出操控
  watch(
    isAnyMenuOpen,
    (open) => {
      if (open) releaseControl()
    },
    { flush: 'sync' }
  )
  watch(
    isHudEditLayerActive,
    (editing) => {
      if (editing) releaseControl()
    },
    { flush: 'sync' }
  )
  watch(
    controlConnectionIdentity,
    () => releaseControl(),
    { flush: 'sync' }
  )

  function handleRoboControlFrame(frame: OperatorInput): void {
    if (!isRoboControlEnabled.value) return
    controlOutput.sender.send(frame)
  }

  function handleCaptureChange(captured: boolean): void {
    isMouseCaptured.value = captured
    if (!captured) {
      sendNeutralControlFrame()
    }
    console.log('[CockpitInput] 鼠标捕获状态:', captured ? '已捕获' : '已释放')
  }

  // ==================== Esc 逐层关闭顺序 ====================
  function dismissOverlay(): boolean {
    if (recordingHotkeyAction.value) {
      recordingHotkeyAction.value = null
      return true
    }
    if (options.dismissRenameModal()) return true
    if (options.dismissContextMenu()) return true
    if (options.dismissRobotActionOverlay()) return true
    for (const visible of [
      isCrosshairSettingsVisible,
      isAmmoPurchaseVisible,
      isRemoteAmmoPurchaseVisible,
      isSettingsVisible
    ]) {
      if (visible.value) {
        visible.value = false
        return true
      }
    }
    if (isDrawingMode.value) {
      store.setDrawingMode(false)
      return true
    }
    if (isHudInteractive.value && !options.workbenchMode.value) {
      isHudInteractive.value = false
      return true
    }
    return false
  }

  // ==================== 全局快捷键与录制 ====================
  function isEditableEventTarget(target: EventTarget | null): boolean {
    if (!target || typeof HTMLElement === 'undefined') return false
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
      return true
    }
    if (target instanceof HTMLElement) {
      return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'))
    }
    return false
  }

  function runGlobalHotkeyAction(action: GlobalHotkeyAction, event?: KeyboardEvent): void {
    switch (action) {
      case 'toggleSettings':
        if (options.onToggleSettings) {
          options.onToggleSettings()
        } else {
          if (!isSettingsVisible.value) {
            releaseControl()
          }
          isSettingsVisible.value = !isSettingsVisible.value
        }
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
        options.onZoomIn()
        break
      case 'zoomOut':
        options.onZoomOut()
        break
      case 'zoomReset':
        if (!options.onZoomReset()) {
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
      globalThis.window?.api?.isDevToolsOpened?.().then((devToolsOpened: boolean) => {
        if (devToolsOpened) {
          globalThis.window?.api?.closeDevTools?.()
        } else {
          globalThis.window?.api?.openDevTools?.()
        }
      })
      event.preventDefault()
      return
    }

    const action = (
      Object.entries(globalHotkeys.value) as Array<[GlobalHotkeyAction, string]>
    ).find(([, hotkeyCode]) => hotkeyCode === code)?.[0]

    if (action) {
      runGlobalHotkeyAction(action, event)
    }
  }

  function handleKeyDown(event: KeyboardEvent): void {
    if (
      options.interactionBlocked.value ||
      recordingHotkeyAction.value !== null ||
      options.isRenameModalVisible.value ||
      isEditableEventTarget(event.target)
    ) {
      return
    }
    handleGlobalHotkey(event)
  }

  function startHotkeyRecording(action: GlobalHotkeyAction): void {
    releaseControl()
    recordingHotkeyAction.value = action
  }

  function cancelHotkeyRecording(): boolean {
    if (!recordingHotkeyAction.value) return false
    recordingHotkeyAction.value = null
    return true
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

    if (robotKeyLabel && typeof globalThis.window?.confirm === 'function') {
      const confirmed = globalThis.window.confirm(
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

  function attachWindowListeners(): void {
    if (typeof globalThis.window?.addEventListener !== 'function') return
    globalThis.window.removeEventListener('keydown', handleKeyDown)
    globalThis.window.addEventListener('keydown', handleKeyDown)
    globalThis.window.removeEventListener('blur', releaseControl)
    globalThis.window.addEventListener('blur', releaseControl)
  }

  function detachWindowKeyListener(): void {
    if (typeof globalThis.window?.removeEventListener !== 'function') return
    globalThis.window.removeEventListener('keydown', handleKeyDown)
  }

  function dispose(): void {
    if (typeof globalThis.window?.removeEventListener === 'function') {
      globalThis.window.removeEventListener('keydown', handleKeyDown)
      globalThis.window.removeEventListener('blur', releaseControl)
    }
    stopControlConnectionWatch()
    stopSessionReleaseControlSub()
    controlOutput.sender.dispose()
  }

  return {
    // Focus & control state
    activeFocusOwner,
    isAnyMenuOpen,
    isRoboControlEnabled,
    isControlBarVisible,
    isRobotActionHintEnabled,
    controlArmed,
    isMouseCaptured,
    controlOutput,

    // Control actions
    armControl,
    releaseControl,
    openSettings,
    dismissOverlay,
    handleRoboControlFrame,
    handleCaptureChange,

    // Global hotkeys & recording
    globalHotkeys,
    recordingHotkeyAction,
    viewportHotkeyLabels,
    formatHotkey,
    startHotkeyRecording,
    cancelHotkeyRecording,
    handleHotkeyRecorderKeydown,
    resetGlobalHotkeys,
    handleKeyDown,

    // Lifecycle
    attachWindowListeners,
    detachWindowKeyListener,
    dispose
  }
}
