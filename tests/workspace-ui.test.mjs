import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

import protobuf from 'protobufjs/light.js'

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const kmSchema2027 = protobuf.Root.fromJSON(
  JSON.parse(read('rules/rm2027/generated/mqtt-proto.json'))
).lookupType('KeyboardMouseControl')

const videoBundle = await build({
  stdin: {
    contents: `
      import { createPinia, setActivePinia } from 'pinia'
      import { computed, effectScope, ref, reactive } from 'vue'
      import { useDashboardStore } from '../src/state/ui/dashboard'
      import { useHudTemplatesStore } from '../src/state/ui/hud-templates'
      import { panelRegistry } from '../src/state/ui/panels'
      import { useConnectionStore } from '../src/state/telemetry/connectionStore'
      import { useCockpitVideo } from '../src/ui/cockpit/useCockpitVideo'
      import { useCockpitInput } from '../src/ui/cockpit/useCockpitInput'
      import { useCockpitHud } from '../src/ui/hud/useCockpitHud'
      import { createMqttSessionController, mqttSessionController } from '../src/app/mqttSessionLifecycle'
      import { createCompetitionRuleManager, competitionRuleManager } from '../src/app/competitionRules'
      import { createActiveCompetitionControlRule, createClientControlOutput } from '../src/app/clientControlOutput'
      import { mqttAdapter } from '../src/communication/mqtt/mqttAdapter'
      import { neutralOperatorInput } from '../core/contracts/OperatorInput'

      export {
        createMqttSessionController,
        createCompetitionRuleManager,
        createActiveCompetitionControlRule,
        createClientControlOutput,
        neutralOperatorInput
      }

      export function createVideoFixture() {
        setActivePinia(createPinia())
        const store = useDashboardStore()
        const scope = effectScope()
        const video = scope.run(() => useCockpitVideo())
        return { store, video, stopScope: () => scope.stop() }
      }

      export function createHudFixture() {
        setActivePinia(createPinia())
        const store = useDashboardStore()
        const hudTemplatesStore = useHudTemplatesStore()
        const scope = effectScope()
        const hud = scope.run(() =>
          useCockpitHud({
            getCurrentConfigFilename: () => 'active-layout.json'
          })
        )
        return {
          store,
          hudTemplatesStore,
          panelRegistry,
          hud,
          stopScope: () => scope.stop()
        }
      }

      export function createInputFixture(custom = {}) {
        setActivePinia(createPinia())
        const store = useDashboardStore()
        const connectionStore = useConnectionStore()
        const interactionBlocked = ref(false)
        const workbenchMode = ref(false)
        const contextMenu = ref({ visible: false, x: 0, y: 0, type: 'create', target: '' })
        const renameModal = reactive({ visible: false, targetId: '', currentTitle: '', newTitle: '' })
        const isAssemblyMenuOpen = ref(false)
        const isDartTargeting = ref(false)
        let exitCaptureCalls = 0
        const scope = effectScope()
        const input = scope.run(() =>
          useCockpitInput({
            interactionBlocked,
            workbenchMode,
            isRenameModalVisible: computed(() => renameModal.visible),
            isContextMenuVisible: computed(() => contextMenu.value.visible),
            isAssemblyMenuOpen,
            isDartTargeting,
            dismissRenameModal: () => {
              if (!renameModal.visible) return false
              renameModal.visible = false
              return true
            },
            dismissContextMenu: () => {
              if (!contextMenu.value.visible) return false
              contextMenu.value.visible = false
              return true
            },
            dismissRobotActionOverlay: () => {
              if (isAssemblyMenuOpen.value || isDartTargeting.value) {
                isAssemblyMenuOpen.value = false
                isDartTargeting.value = false
                return true
              }
              return false
            },
            exitCapture: () => {
              exitCaptureCalls += 1
              custom.onExitCapture?.()
            },
            onZoomIn: () => {},
            onZoomOut: () => {},
            onZoomReset: () => false,
            controlOutput: custom.controlOutput,
            sessionController: custom.sessionController,
            ruleManager: custom.ruleManager
          })
        )
        return {
          store,
          connectionStore,
          interactionBlocked,
          workbenchMode,
          contextMenu,
          renameModal,
          isAssemblyMenuOpen,
          isDartTargeting,
          input,
          mqttSessionController: custom.sessionController ?? mqttSessionController,
          competitionRuleManager: custom.ruleManager ?? competitionRuleManager,
          mqttAdapter,
          getExitCaptureCalls: () => exitCaptureCalls,
          stopScope: () => {
            input.dispose()
            scope.stop()
          }
        }
      }
    `,
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    loader: 'ts'
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  tsconfig: fileURLToPath(new URL('../tsconfig.json', import.meta.url))
})
const {
  createVideoFixture,
  createInputFixture,
  createHudFixture,
  createMqttSessionController,
  createCompetitionRuleManager,
  createActiveCompetitionControlRule,
  createClientControlOutput,
  neutralOperatorInput
} = await import(
  `data:text/javascript;base64,${Buffer.from(videoBundle.outputFiles[0].contents).toString('base64')}`
)

test('workspace keeps the Dashboard mounted outside tool-page navigation', () => {
  const app = read('src/app/App.vue')
  assert.match(app, /<Dashboard ref="dashboard"/)
  assert.doesNotMatch(app, /<Dashboard[^>]*v-if/)
  assert.match(app, /<KeepAlive><component :is="components\[page\]"/)
  assert.match(app, /:key="page" ref="activeTool"/)
  assert.match(app, /<dialog[^>]*ref="menu"/)
  assert.match(app, /:inert="menuOpen"/)
  assert.match(app, /dashboard\.value\?\.releaseControl\(\)/)
  assert.doesNotMatch(app, /dock-wrapper/)
  assert.match(app, /setCustomHudMode\(true\)/)
  assert.match(app, /bnguclient\.hudPresentation/)
  assert.match(
    `${read('src/pages/Cockpit.vue')}\n${read('src/ui/hud/CockpitHudWorkspace.vue')}`,
    /workbenchMode \|\| isHudInteractive \|\| customHudMode/
  )
  assert.match(read('src/pages/Settings.vue'), /const isF11Enabled = ref\(localStorage.getItem\(F11_STORAGE_KEY\) !== '0'\)/)
})

test('control is explicitly armed and released on menus, identity changes and window blur', () => {
  const dashboard = `${read('src/pages/Cockpit.vue')}\n${read('src/ui/cockpit/useCockpitInput.ts')}`
  assert.match(dashboard, /const controlArmed = ref\(false\)/)
  assert.match(dashboard, /controlArmed\.value &&\s*!isAnyMenuOpen\.value &&\s*connectionStore\.connected &&\s*!isDrawingMode\.value/)
  assert.match(dashboard, /watch\(\s*isAnyMenuOpen,\s*\(?open\)?\s*=>\s*\{\s*if \(open\) releaseControl\(\)/)
  assert.match(dashboard, /options\.exitCapture\(\)|roboControlRef\.value\?\.exitCapture\(\)/)
  assert.match(dashboard, /window\.addEventListener\('blur', releaseControl\)/)
  assert.match(dashboard, /window\.removeEventListener\('blur', releaseControl\)/)
  assert.match(read('src/ui/control/RobotActionHint.vue'), /if \(!props.enabled \|\| event.repeat\) return/)
})

test('telemetry page uses real state and bounded samples rather than random robots', () => {
  const telemetry = read('src/pages/Telemetry.vue')
  assert.match(telemetry, /useRobotStore/)
  assert.match(telemetry, /useConnectionStore/)
  assert.match(telemetry, /current\.healthUpdatedAt === sampledHealthAt/)
  assert.match(telemetry, /\.slice\(-120\)/)
  assert.doesNotMatch(telemetry, /Math\.random|initSampleRobots|simRunning|simInterval/)
  assert.match(telemetry, /healthFreshness.value !== 'fresh'/)
})

test('new workspace views do not decode MQTT or import RM2026 implementations', () => {
  for (const path of [
    'src/app/App.vue',
    'src/ui/cockpit/CockpitOverlay.vue',
    'src/ui/cockpit/CockpitViewport.vue',
    'src/ui/setup/SetupWizardDialog.vue',
    'src/ui/setup/RuleConfigSchemaRenderer.vue',
    'src/ui/hud/CockpitHudWorkspace.vue',
    'src/pages/Settings.vue',
    'src/pages/Telemetry.vue'
  ]) {
    assert.doesNotMatch(read(path), /from ['"][^'"]*(?:rules\/rm2026|mqttPayloadDecoder|mqtt_data|protobuf|adaptor\/tauri)/, path)
  }
})

test('CockpitViewport stays mounted and useCockpitVideo guards against stale startup and cleans up on switch or stop', async () => {
  const cockpit = read('src/pages/Cockpit.vue')
  const viewport = read('src/ui/cockpit/CockpitViewport.vue')
  assert.match(cockpit, /<CockpitViewport/)
  assert.doesNotMatch(cockpit, /<CockpitViewport[^>]*v-if/)
  assert.match(viewport, /<video/)
  assert.match(viewport, /<img/)
  assert.match(viewport, /<canvas/)
  assert.match(viewport, /class="video-stream-area"/)

  let resolveSlowUdpStart
  let udpStopCalls = 0
  let frameUnlistened = 0
  let statsUnlistened = 0
  let statsHandler = null
  let cameraTrackStopped = 0

  globalThis.window = {
    devicePixelRatio: 1.5,
    localStorage: {
      getItem: () => null,
      setItem: () => {}
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    api: {
      readVideoFile: async () => new Uint8Array([1, 2, 3]).buffer,
      udpStream: {
        getDecodeCapabilities: async () => ({
          nativeVideoAvailable: true,
          backendFfmpegAvailable: true
        }),
        setNativeViewport: async () => {},
        onFrame: async () => () => { frameUnlistened += 1 },
        onStats: (cb) => {
          statsHandler = cb
          return () => { statsUnlistened += 1 }
        },
        start: () => new Promise(resolve => { resolveSlowUdpStart = resolve }),
        stop: async () => { udpStopCalls += 1; return { success: true } },
        getStatus: async () => ({ running: true })
      }
    }
  }
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    writable: true,
    value: {
      mediaDevices: {
        enumerateDevices: async () => [],
        getUserMedia: async () => ({
          getVideoTracks: () => [{ label: 'TestCam', getSettings: () => ({ width: 1280, height: 720, deviceId: 'cam1' }) }],
          getTracks: () => [{ kind: 'video', stop: () => { cameraTrackStopped += 1 } }]
        })
      }
    }
  })

  const { store, video, stopScope } = createVideoFixture()
  try {
    const mockVideoEl = { srcObject: null, src: '', poster: '', loop: false, play: async () => {} }
    const mockCanvasEl = { width: 0, height: 0, getContext: () => ({ drawImage: () => {} }) }
    const mockImgEl = { naturalWidth: 1920, naturalHeight: 1080 }
    const mockAreaEl = { getBoundingClientRect: () => ({ x: 10, y: 20, width: 1280, height: 720 }) }
    video.bindElements({
      videoEl: mockVideoEl,
      udpCanvasEl: mockCanvasEl,
      udpMjpegImageEl: mockImgEl,
      videoAreaEl: mockAreaEl
    })

    // 1. Start UDP stream, then stop before start() resolves -> late resolution must not mark connected
    store.videoSource = 'udp'
    store.udpConfig = { ...store.udpConfig, renderer: 'mjpeg', codec: 'h265' }
    const pendingConnect = video.connect()
    while (!resolveSlowUdpStart) {
      await new Promise(r => setImmediate(r))
    }
    await video.stop()
    assert.equal(store.wasConnected, false)
    assert.equal(store.udpStreamStatus, 'disconnected')

    resolveSlowUdpStart({ success: true, mjpegStreamUrl: 'http://127.0.0.1:19000/stream.mjpeg' })
    await pendingConnect

    assert.equal(store.wasConnected, false, 'stale startup must not mark stopped screen connected')
    assert.equal(store.udpStreamStatus, 'disconnected')
    assert.equal(video.udpBackendMjpegActive.value, false)
    assert.ok(frameUnlistened >= 1, 'stale startup must clean up frame listener')

    // 2. Normal UDP start -> first frame arrival -> switch source to camera -> cleans up UDP and stops camera track on stop
    globalThis.window.api.udpStream.start = async () => ({
      success: true,
      mjpegStreamUrl: 'http://127.0.0.1:19000/stream.mjpeg'
    })
    await video.connect()
    assert.equal(store.wasConnected, true)
    assert.equal(store.udpStreamStatus, 'connected')
    assert.equal(video.udpBackendMjpegActive.value, true)
    assert.equal(store.videoStatus, '等待首帧...')

    video.handleMjpegStreamLoad({ target: { naturalWidth: 1920, naturalHeight: 1080 } })
    assert.equal(store.videoStatus, '')
    assert.deepEqual(store.videoSize, { width: 1920, height: 1080 })

    statsHandler?.({ fps: 60, bytesPerSecond: 500000, stats: { receivedFrames: 120, decoderBackend: 'gpu-ffmpeg', outputWidth: 1920, outputHeight: 1080 } })
    assert.equal(store.udpStats.fps, 60)
    assert.equal(video.udpDecoderBackendLabel.value, 'FFmpeg 兼容显示')

    // Switch to camera source
    await video.switchSource('camera', true)
    assert.equal(store.wasConnected, true)
    assert.equal(video.activeVideoSource.value, 'camera')
    assert.equal(video.udpBackendMjpegActive.value, false)
    assert.ok(statsUnlistened >= 1)

    // Stop camera source -> media track must be stopped
    await video.stop()
    assert.equal(store.wasConnected, false)
    assert.equal(cameraTrackStopped, 1)
  } finally {
    video.dispose()
    stopScope()
    delete globalThis.window
    if (originalNavigator) {
      Object.defineProperty(globalThis, 'navigator', originalNavigator)
    } else {
      delete globalThis.navigator
    }
  }
})

test('SetupWizardDialog and Settings emit connection intents and useCockpitInput centralizes focus ownership, manual arming and Esc order', async () => {
  const wizardDialog = read('src/ui/setup/SetupWizardDialog.vue')
  const customSettings = read('src/pages/Settings.vue')
  assert.match(customSettings, /<VideoSourceManager/)
  assert.match(customSettings, /<RoboModeSettings/)
  assert.match(customSettings, /<DashboardConfigManager/)
  assert.match(customSettings, /<RuleConfigSchemaRenderer/)
  assert.match(wizardDialog, /<RuleConfigSchemaRenderer/)
  assert.match(wizardDialog, /emit\('confirm-and-connect'\)/)
  assert.match(wizardDialog, /emit\('connect-mqtt'\)/)
  assert.match(wizardDialog, /emit\('disconnect-mqtt'\)/)
  assert.match(wizardDialog, /emit\('start-udp'/)

  let blurListener = null
  let mqttRevision = 10
  let currentClientId = '3'
  globalThis.window = {
    localStorage: {
      getItem: () => null,
      setItem: () => {}
    },
    addEventListener: (event, cb) => {
      if (event === 'blur') blurListener = cb
    },
    removeEventListener: () => {}
  }

  const fixture = createInputFixture()
  const {
    store,
    connectionStore,
    interactionBlocked,
    contextMenu,
    renameModal,
    isAssemblyMenuOpen,
    input,
    mqttSessionController,
    competitionRuleManager,
    mqttAdapter,
    getExitCaptureCalls,
    stopScope
  } = fixture

  const origConnect = mqttAdapter.connect
  const origDisconnect = mqttAdapter.disconnect
  const origGetStatus = mqttAdapter.getStatus
  const origOnMessage = mqttAdapter.onMessage
  const origOnStatus = mqttAdapter.onStatus
  const origPublishRaw = mqttAdapter.publishRaw

  mqttAdapter.connect = async (opts) => {
    currentClientId = String(opts.clientId ?? '3')
    mqttRevision += 1
    return true
  }
  mqttAdapter.disconnect = async () => {
    mqttRevision += 1
    return true
  }
  mqttAdapter.getStatus = async () => ({
    status: 'connected',
    connected: true,
    clientId: currentClientId,
    revision: mqttRevision,
    sessionId: mqttRevision
  })
  mqttAdapter.onMessage = async () => () => {}
  mqttAdapter.onStatus = async () => () => {}
  mqttAdapter.publishRaw = async () => true

  const stopConnSync = mqttSessionController.onConnectionStateChange(snapshot => {
    store.mqttStatus = snapshot.status
    connectionStore.connected = snapshot.connected
    connectionStore.activeClientId = snapshot.activeClientId
  })

  try {
    input.attachWindowListeners()
    assert.equal(input.activeFocusOwner.value, 'cockpit-control')
    assert.equal(input.controlArmed.value, false)

    // Cannot arm when MQTT is disconnected
    assert.equal(input.armControl(), false)
    assert.equal(input.controlArmed.value, false)

    // Select operator position and connect MQTT -> still requires manual arming
    const slot = competitionRuleManager.activeRule.value.operatorRoleSlots.find(s => s.connectable)
    competitionRuleManager.selectOperatorPosition('red', slot.roleKey)
    const connectRes = await mqttSessionController.connect({ brokerUrl: 'mqtt://127.0.0.1:3333', port: 3333 })
    assert.equal(connectRes.success, true)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(mqttSessionController.state.sessionReady, true)
    assert.equal(connectionStore.connected, true)
    assert.equal(input.controlArmed.value, false)

    // Manually arm control -> enabled
    assert.equal(input.armControl(), true)
    assert.equal(input.controlArmed.value, true)
    assert.equal(input.isRoboControlEnabled.value, true)

    // Opening settings modal -> focus owner becomes 'cockpit-dialog' and control immediately exits
    store.isSettingsVisible = true
    assert.equal(input.activeFocusOwner.value, 'cockpit-dialog')
    assert.equal(input.controlArmed.value, false)
    assert.equal(input.isRoboControlEnabled.value, false)
    assert.ok(getExitCaptureCalls() >= 1)

    // Closing settings modal -> focus returns to 'cockpit-control' but control remains disarmed until manually re-armed
    assert.equal(input.dismissOverlay(), true)
    assert.equal(store.isSettingsVisible, false)
    assert.equal(input.activeFocusOwner.value, 'cockpit-control')
    assert.equal(input.controlArmed.value, false)

    // Re-arm, then enter HUD edit mode -> focus owner becomes 'hud-edit' and control immediately exits
    assert.equal(input.armControl(), true)
    assert.equal(input.controlArmed.value, true)
    store.isHudInteractive = true
    assert.equal(input.activeFocusOwner.value, 'hud-edit')
    assert.equal(input.controlArmed.value, false)
    assert.equal(input.isRoboControlEnabled.value, false)

    // Esc exits HUD edit overlays in priority order (renameModal -> contextMenu -> drawingMode -> hudInteractive)
    contextMenu.value.visible = true
    renameModal.visible = true
    store.setDrawingMode(true)
    assert.equal(input.dismissOverlay(), true)
    assert.equal(renameModal.visible, false)
    assert.equal(contextMenu.value.visible, true)
    assert.equal(input.dismissOverlay(), true)
    assert.equal(contextMenu.value.visible, false)
    assert.equal(input.dismissOverlay(), true)
    assert.equal(store.isDrawingMode, false)
    assert.equal(input.dismissOverlay(), true)
    assert.equal(store.isHudInteractive, false)
    assert.equal(input.activeFocusOwner.value, 'cockpit-control')
    assert.equal(input.controlArmed.value, false)

    // Re-arm, then window blur -> immediately exits control
    assert.equal(input.armControl(), true)
    assert.equal(input.controlArmed.value, true)
    blurListener?.()
    assert.equal(input.controlArmed.value, false)

    // Re-arm, then session releaseControl (operator position / rule switch) -> immediately exits control
    assert.equal(input.armControl(), true)
    assert.equal(input.controlArmed.value, true)
    mqttSessionController.releaseControl()
    assert.equal(input.controlArmed.value, false)

    // Re-arm, then MQTT disconnect -> immediately exits control; reconnecting still requires manual arming
    assert.equal(input.armControl(), true)
    assert.equal(input.controlArmed.value, true)
    await mqttSessionController.disconnect()
    assert.equal(input.controlArmed.value, false)
    await mqttSessionController.connect({ brokerUrl: 'mqtt://127.0.0.1:3333', port: 3333 })
    assert.equal(input.controlArmed.value, false)

    // Hotkey recording and workspace menu focus precedence
    input.startHotkeyRecording('zoomIn')
    assert.equal(input.activeFocusOwner.value, 'hotkey-recording')
    interactionBlocked.value = true
    assert.equal(input.activeFocusOwner.value, 'workspace-menu')
    interactionBlocked.value = false
    assert.equal(input.activeFocusOwner.value, 'hotkey-recording')

    // RobotActionHint menus also own dialog focus and close via Esc
    input.recordingHotkeyAction.value = null
    isAssemblyMenuOpen.value = true
    assert.equal(input.activeFocusOwner.value, 'cockpit-dialog')
    assert.equal(input.dismissOverlay(), true)
    assert.equal(isAssemblyMenuOpen.value, false)
    assert.equal(input.activeFocusOwner.value, 'cockpit-control')
  } finally {
    stopConnSync()
    await mqttSessionController.disconnect()
    mqttAdapter.connect = origConnect
    mqttAdapter.disconnect = origDisconnect
    mqttAdapter.getStatus = origGetStatus
    mqttAdapter.onMessage = origOnMessage
    mqttAdapter.onStatus = origOnStatus
    mqttAdapter.publishRaw = origPublishRaw
    stopScope()
    delete globalThis.window
  }
})

test('CockpitOverlay stays compact HUD while CockpitHudWorkspace and useCockpitHud manage custom panels, drawing and layout persistence', async () => {
  const cockpit = read('src/pages/Cockpit.vue')
  const hudWorkspace = read('src/ui/hud/CockpitHudWorkspace.vue')

  // Cockpit.vue composes CockpitOverlay + CockpitHudWorkspace without hosting custom HudPanel/DrawingLayer directly
  assert.match(cockpit, /<CockpitOverlay/)
  assert.match(cockpit, /<CockpitHudWorkspace/)
  assert.doesNotMatch(cockpit, /<HudPanel/)
  assert.doesNotMatch(cockpit, /<DrawingLayer/)
  assert.doesNotMatch(cockpit, /<HudContextMenu/)

  // CockpitHudWorkspace hosts custom panels and drawing layer; edit layer only receives mouse events when interactive
  assert.match(hudWorkspace, /<HudPanel/)
  assert.match(hudWorkspace, /<DrawingLayer/)
  assert.match(hudWorkspace, /<HudContextMenu/)
  assert.match(hudWorkspace, /\.hud-layer\s*\{[^}]*pointer-events:\s*none/)
  assert.match(hudWorkspace, /\.hud-layer\.interactive\s*\{[^}]*pointer-events:\s*auto/)

  globalThis.window = {
    localStorage: {
      getItem: () => null,
      setItem: () => {}
    }
  }
  const fixture = createHudFixture()
  const { store, hudTemplatesStore, panelRegistry, hud, stopScope } = fixture

  try {
    // Seed a custom template and a built-in template
    hudTemplatesStore.templates = {
      'vehicle-attitude': {
        id: 'vehicle-attitude',
        title: '机体姿态',
        position: { top: '20px', left: '20px' },
        size: { width: '240px', height: '180px' },
        options: { resizable: true, hideTitleBar: false, transparent: false, opacity: 1, defaultVisible: true },
        content: { component: 'VehicleAttitude', props: {} },
        widgets: []
      },
      'custom-1': {
        id: 'custom-1',
        title: '自定义窗口1',
        position: { top: '100px', left: '120px' },
        size: { width: '300px', height: '220px' },
        options: { resizable: true, hideTitleBar: false, transparent: false, opacity: 0.9, defaultVisible: true },
        widgets: [{ id: 'w1', styleId: 'health-bar', position: { x: 10, y: 10 }, size: { width: 120, height: 40 } }]
      }
    }
    hud.panelVisibility['机体姿态'] = true
    hud.panelVisibility['自定义窗口1'] = true

    // Context menu ignored when not in HUD edit mode
    let prevented = false
    hud.handleHudContextMenu({ clientX: 50, clientY: 60, preventDefault: () => { prevented = true } })
    assert.equal(hud.contextMenu.value.visible, false)
    assert.equal(prevented, false)

    // Enter HUD edit mode -> context menu opens
    store.isHudInteractive = true
    hud.handleHudContextMenu({ clientX: 50, clientY: 60, preventDefault: () => { prevented = true } })
    assert.equal(prevented, true)
    assert.equal(hud.contextMenu.value.visible, true)
    assert.equal(hud.contextMenu.value.type, 'create')
    assert.equal(hud.dismissContextMenu(), true)
    assert.equal(hud.contextMenu.value.visible, false)

    // Rename custom panel -> updates store and visibility map without ghost keys
    let renamedArgs = null
    hudTemplatesStore.renameTemplate = async (id, newTitle) => {
      renamedArgs = { id, newTitle }
      hudTemplatesStore.templates[id].title = newTitle
    }
    hud.handleRenamePanel('自定义窗口1')
    assert.equal(hud.renameModal.visible, true)
    assert.equal(hud.renameModal.targetId, 'custom-1')
    hud.renameModal.newTitle = '主战术面板'
    await hud.confirmRename()
    assert.deepEqual(renamedArgs, { id: 'custom-1', newTitle: '主战术面板' })
    assert.equal(hud.panelVisibility['自定义窗口1'], undefined)
    assert.equal(hud.panelVisibility['主战术面板'], true)

    // Layout snapshot reads live panel position from panelRegistry and config load restores both template and live panel
    let appliedPos = null
    panelRegistry.set('主战术面板', {
      id: 'custom-1',
      title: '主战术面板',
      getPosition: () => ({ top: '140px', left: '160px', right: '', bottom: '', width: '340px', height: '260px' }),
      setPosition: (pos) => { appliedPos = pos }
    })
    const snapshot = hud.getCurrentDashboardConfig()
    const snapCustom = snapshot.panels.find(p => p.id === 'custom-1')
    assert.deepEqual(snapCustom.position, { top: '140px', left: '160px', right: '', bottom: '' })
    assert.deepEqual(snapCustom.size, { width: '340px', height: '260px' })

    hud.handleDashboardConfigLoaded({
      name: '竞赛配置A',
      version: '1.0',
      createdAt: '',
      modifiedAt: '',
      panels: [
        {
          id: 'custom-1',
          title: '主战术面板',
          visible: false,
          position: { top: '200px', left: '220px' },
          size: { width: '400px', height: '300px' },
          options: { hideTitleBar: true, transparent: true, opacity: 0.8 }
        }
      ]
    })
    assert.equal(hud.panelVisibility['主战术面板'], false)
    assert.deepEqual(hudTemplatesStore.templates['custom-1'].position, { top: '200px', left: '220px' })
    assert.deepEqual(appliedPos, {
      top: '200px',
      left: '220px',
      right: undefined,
      bottom: undefined,
      width: '400px',
      height: '300px'
    })

    // Drawing template placement activates drawing mode and loads XML into DrawingLayer
    let loadedXml = null
    hud.setDrawingLayerRef({
      loadTemplateFromXML: (xml) => { loadedXml = xml }
    })
    assert.equal(store.isDrawingMode, false)
    hud.handlePlaceGraphicTemplate({
      category: 'aim',
      template: { filename: 'cross.xml', content: '<FixedGraphic></FixedGraphic>' }
    })
    assert.equal(store.isDrawingMode, true)
    await new Promise(r => setImmediate(r))
    assert.equal(loadedXml, '<FixedGraphic></FixedGraphic>')

    // Exiting HUD edit mode auto-saves panel widgets
    let savedTemplateWidgets = null
    hudTemplatesStore.saveWidgetsToTemplate = async (id, widgets) => {
      savedTemplateWidgets = { id, widgets }
    }
    hud.setPanelContainerRef('主战术面板', {
      addWidget: () => {},
      setWidgets: () => {},
      getWidgets: () => [{ id: 'w2', styleId: 'ammo', position: { x: 0, y: 0 }, size: { width: 100, height: 50 } }]
    })
    store.isHudInteractive = false
    await new Promise(r => setImmediate(r))
    assert.equal(savedTemplateWidgets?.id, 'custom-1')
    assert.equal(savedTemplateWidgets?.widgets.length, 1)
  } finally {
    panelRegistry.delete('主战术面板')
    stopScope()
    delete globalThis.window
  }
})

test('same-session settings open/close stops regular frames, emits neutral, stays disarmed, resumes on manual re-arm, and drops late stale frames', async () => {
  const tick = () => new Promise(resolve => setImmediate(resolve))
  const makeDeferred = () => {
    let resolve
    const promise = new Promise(done => { resolve = done })
    return { promise, resolve }
  }
  const createMemoryStorage = () => {
    const data = new Map()
    return {
      getItem: key => data.get(key) ?? null,
      setItem: (key, value) => { data.set(key, String(value)) },
      removeItem: key => { data.delete(key) }
    }
  }

  globalThis.window = {
    localStorage: createMemoryStorage(),
    addEventListener: () => {},
    removeEventListener: () => {}
  }

  let backendRevision = 10
  let backendSessionId = 1
  let currentClientId = '3'
  const published = []
  let activeEncodeGate = null

  const ruleManager = createCompetitionRuleManager({ storage: createMemoryStorage() })
  const slot = ruleManager.activeRule.value.operatorRoleSlots.find(s => s.connectable)
  ruleManager.selectOperatorPosition('red', slot.roleKey)

  const sessionController = createMqttSessionController({
    ruleManager,
    transport: {
      async connect(config) {
        currentClientId = String(config.clientId)
        backendRevision += 1
        backendSessionId += 1
        return true
      },
      async disconnect() {
        backendRevision += 1
        return true
      },
      async getStatus() {
        return {
          status: 'connected',
          connected: true,
          clientId: currentClientId,
          revision: backendRevision,
          sessionId: backendSessionId
        }
      }
    },
    startRule: async () => () => {}
  })

  const baseRule = createActiveCompetitionControlRule(ruleManager)
  const controlRule = {
    inputPolicy: baseRule.inputPolicy,
    async encode(frame) {
      if (activeEncodeGate && frame.pressedKeys.includes('KeyW')) {
        const gate = activeEncodeGate
        activeEncodeGate = null
        await gate.promise
      }
      return baseRule.encode(frame)
    }
  }

  const controlOutput = createClientControlOutput(controlRule, {
    sessionController,
    ruleManager,
    publishRaw: async (topic, payload, connection) => {
      published.push({
        topic,
        decoded: kmSchema2027.decode(payload),
        connection: { ...connection }
      })
      return true
    }
  })

  let captured = false
  const fixture = createInputFixture({
    controlOutput,
    sessionController,
    ruleManager,
    onExitCapture: () => {
      if (captured) {
        captured = false
        fixture.input.handleCaptureChange(false)
      }
    }
  })

  const { store, connectionStore, input, stopScope } = fixture
  const stopConnSync = sessionController.onConnectionStateChange(snapshot => {
    store.mqttStatus = snapshot.status
    connectionStore.connected = snapshot.connected
    connectionStore.activeClientId = snapshot.activeClientId
  })

  try {
    // 1. Connect MQTT session and manually arm control
    const connectRes = await sessionController.connect({ host: '127.0.0.1', port: 3333 })
    assert.equal(connectRes.success, true)
    const firstStamp = { ...sessionController.state.connectionStamp }
    assert.equal(input.armControl(), true)
    captured = true
    input.handleCaptureChange(true)

    // Holding KeyW sends a regular frame
    input.handleRoboControlFrame({
      ...neutralOperatorInput(),
      pressedKeys: ['KeyW']
    })
    await tick()
    assert.equal(published.length, 1)
    assert.equal(published[0].topic, 'KeyboardMouseControl')
    assert.equal(published[0].decoded.keyboardValue, 1)
    assert.deepEqual(published[0].connection, firstStamp)

    // 2. Start another held-key frame that is still encoding when settings open
    const staleInFlightGate = makeDeferred()
    activeEncodeGate = staleInFlightGate
    input.handleRoboControlFrame({
      ...neutralOperatorInput(),
      pressedKeys: ['KeyW']
    })

    // Open settings while holding KeyW -> regular frames stop and neutral zeroing frame publishes in valid session
    store.isSettingsVisible = true
    assert.equal(input.controlArmed.value, false)
    assert.equal(input.isRoboControlEnabled.value, false)

    // Any further regular frames while settings are open are ignored
    input.handleRoboControlFrame({
      ...neutralOperatorInput(),
      pressedKeys: ['KeyW']
    })
    await tick()

    // Neutral frame published in the still-valid session
    assert.equal(published.length, 2)
    assert.equal(published[1].decoded.keyboardValue, 0)
    assert.equal(published[1].decoded.mouseX, 0)
    assert.equal(published[1].decoded.mouseY, 0)
    assert.equal(published[1].decoded.leftButtonDown, false)
    assert.deepEqual(published[1].connection, firstStamp)

    // Resolve the late pre-settings KeyW encode -> must NOT publish!
    staleInFlightGate.resolve()
    await tick()
    assert.equal(published.length, 2)

    // 3. Close settings -> control stays disarmed; regular frames still do not publish
    assert.equal(input.dismissOverlay(), true)
    assert.equal(store.isSettingsVisible, false)
    assert.equal(input.controlArmed.value, false)
    assert.equal(input.isRoboControlEnabled.value, false)
    input.handleRoboControlFrame({
      ...neutralOperatorInput(),
      pressedKeys: ['KeyD']
    })
    await tick()
    assert.equal(published.length, 2)

    // 4. Manually re-enable in the SAME MQTT session -> new frames publish!
    assert.equal(input.armControl(), true)
    captured = true
    input.handleCaptureChange(true)
    input.handleRoboControlFrame({
      ...neutralOperatorInput(),
      mouse: { deltaX: 15, deltaY: -4, wheelSteps: 0 },
      pressedKeys: ['KeyD']
    })
    await tick()
    assert.equal(published.length, 3)
    assert.equal(published[2].decoded.keyboardValue, 8)
    assert.equal(published[2].decoded.mouseX, 15)
    assert.equal(published[2].decoded.mouseY, 4)
    assert.deepEqual(published[2].connection, firstStamp)

    // 5. Late old frame across session/connection revision change must be dropped (never stamped with new session)
    const crossSessionGate = makeDeferred()
    activeEncodeGate = crossSessionGate
    input.handleRoboControlFrame({
      ...neutralOperatorInput(),
      pressedKeys: ['KeyW']
    })

    // Reconnect with the SAME clientId but a newer backend sessionId/revision
    await sessionController.disconnect()
    await sessionController.waitForTeardown()
    const reconnectRes = await sessionController.connect({ host: '127.0.0.1', port: 3333 })
    assert.equal(reconnectRes.success, true)
    const secondStamp = { ...sessionController.state.connectionStamp }
    assert.notDeepEqual(secondStamp, firstStamp)
    assert.equal(input.armControl(), true)

    // Old encode finishes late -> must NOT publish on old or new session
    crossSessionGate.resolve()
    await tick()
    assert.equal(published.length, 3)

    // New frame on new session publishes with secondStamp
    input.handleRoboControlFrame({
      ...neutralOperatorInput(),
      pressedKeys: ['KeyA']
    })
    await tick()
    assert.equal(published.length, 4)
    assert.equal(published[3].decoded.keyboardValue, 4)
    assert.deepEqual(published[3].connection, secondStamp)
  } finally {
    stopConnSync()
    await sessionController.disconnect()
    sessionController.dispose()
    stopScope()
    delete globalThis.window
  }
})
