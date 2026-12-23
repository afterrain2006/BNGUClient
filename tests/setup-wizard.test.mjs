import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { compileScript, compileTemplate, parse } from 'vue/compiler-sfc'
import protobuf from 'protobufjs/light.js'

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const kmSchema2027 = protobuf.Root.fromJSON(
  JSON.parse(read('rules/rm2027/generated/mqtt-proto.json'))
).lookupType('KeyboardMouseControl')

const bundle = await build({
  stdin: {
    contents: `
      export { createSSRApp, effectScope, nextTick, ref, reactive, computed, h } from 'vue'
      export { renderToString } from '@vue/server-renderer'
      export { createPinia, setActivePinia } from 'pinia'
      export { useDashboardStore } from '../src/state'
      export { useConnectionStore } from '../src/state/telemetry/connectionStore'
      export { createCompetitionRuleManager } from '../src/app/competitionRules'
      export {
        createSetupConfigStore,
        WIZARD_STEPS,
        SETUP_CONFIG_STORAGE_KEY
      } from '../src/app/setupConfigStore'
      export { createMqttSessionController } from '../src/app/mqttSessionLifecycle'
      export {
        createActiveCompetitionControlRule,
        createClientControlOutput
      } from '../src/app/clientControlOutput'
      export { createCompetitionRuleConfigSchema } from '../core/rules/identitySchema'
      export { neutralOperatorInput } from '../core/contracts/OperatorInput'
      export { useCockpitVideo } from '../src/ui/cockpit/useCockpitVideo'
      export { useCockpitInput } from '../src/ui/cockpit/useCockpitInput'
      export { default as SetupWizardDialog } from '../src/ui/setup/SetupWizardDialog.vue'
      export { default as RuleConfigSchemaRenderer } from '../src/ui/setup/RuleConfigSchemaRenderer.vue'
    `,
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    loader: 'ts'
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  tsconfig: fileURLToPath(new URL('../tsconfig.json', import.meta.url)),
  plugins: [
    {
      name: 'compile-setup-vue-sfc',
      setup(buildObj) {
        let idCounter = 0
        buildObj.onLoad({ filter: /\.vue$/ }, ({ path }) => {
          const source = readFileSync(path, 'utf8')
          const { descriptor } = parse(source, { filename: path })
          const scopeId = `wizard-test-${++idCounter}`
          const hasScript = Boolean(descriptor.script || descriptor.scriptSetup)
          const compiledScript = hasScript
            ? compileScript(descriptor, {
                id: scopeId,
                inlineTemplate: false
              })
            : null
          const compiledTemplate = descriptor.template
            ? compileTemplate({
                id: scopeId,
                filename: path,
                source: descriptor.template.content,
                compilerOptions: {
                  bindingMetadata: compiledScript?.bindings
                }
              })
            : null

          const scriptCode = compiledScript
            ? compiledScript.content.replace(/export default\s+/, 'const __sfc__ = ')
            : 'const __sfc__ = {}'
          const templateCode = compiledTemplate
            ? compiledTemplate.code.replace(/export function render/, 'function __render__')
            : ''
          const attachRender = compiledTemplate ? '\n__sfc__.render = __render__\n' : ''

          return {
            contents: `${scriptCode}\n${templateCode}${attachRender}\nexport default __sfc__`,
            loader: 'ts'
          }
        })
      }
    },
    {
      name: 'mock-tauri-apis',
      setup(buildObj) {
        buildObj.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({
          path: 'mock-tauri-core',
          namespace: 'mock'
        }))
        buildObj.onLoad({ filter: /^mock-tauri-core$/, namespace: 'mock' }, () => ({
          contents: `export async function invoke() { return true }`,
          loader: 'js'
        }))
        buildObj.onResolve({ filter: /^@tauri-apps\/api\/event$/ }, () => ({
          path: 'mock-tauri-event',
          namespace: 'mock'
        }))
        buildObj.onLoad({ filter: /^mock-tauri-event$/, namespace: 'mock' }, () => ({
          contents: `export async function listen() { return () => {} }`,
          loader: 'js'
        }))
      }
    }
  ]
})

const {
  createSSRApp,
  effectScope,
  nextTick,
  ref,
  reactive,
  computed,
  h,
  renderToString,
  createPinia,
  setActivePinia,
  useDashboardStore,
  useConnectionStore,
  createCompetitionRuleManager,
  createSetupConfigStore,
  WIZARD_STEPS,
  SETUP_CONFIG_STORAGE_KEY,
  createMqttSessionController,
  createActiveCompetitionControlRule,
  createClientControlOutput,
  createCompetitionRuleConfigSchema,
  neutralOperatorInput,
  useCockpitVideo,
  useCockpitInput,
  SetupWizardDialog,
  RuleConfigSchemaRenderer
} = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`
)

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, String(value))
    },
    removeItem: key => {
      map.delete(key)
    }
  }
}

test('startup opens wizard by default, restores saved config, and gates auto-connect on confirmed valid config', () => {
  const cockpit = read('src/pages/Cockpit.vue')
  assert.match(cockpit, /isSettingsVisible\.value = true/)
  assert.match(cockpit, /setupConfigStore\.shouldAutoConnectMqttOnStartup\.value/)
  assert.match(cockpit, /setupConfigStore\.isConfigEpochCurrent\(mountEpoch\)/)

  // 1. Fresh launch -> should not auto-connect
  const freshStorage = createMemoryStorage()
  const rm1 = createCompetitionRuleManager({ storage: freshStorage, persistLegacyKeys: false })
  const freshStore = createSetupConfigStore({ storage: freshStorage, ruleManager: rm1 })
  assert.equal(freshStore.loadSource.value, 'fresh')
  assert.equal(freshStore.shouldAutoConnectMqttOnStartup.value, false)

  // 2. Migrated legacy config -> keeps original records & requires manual confirmation before auto-connect
  const legacyStorage = createMemoryStorage({
    'bnguclient.competitionRule.v1': 'rm2026',
    'bnguclient.operatorPositions.v1': JSON.stringify({
      rm2026: {
        ruleId: 'rm2026',
        team: 'red',
        roleKey: 'hero-1',
        robotId: 1,
        clientId: '1',
        displayLabel: '红方 英雄'
      }
    }),
    'bnguclient.hudPresentation': 'custom',
    'bnguclient.f11Enabled': '0'
  })
  const rm2 = createCompetitionRuleManager({ storage: legacyStorage, persistLegacyKeys: false })
  const migratedStore = createSetupConfigStore({ storage: legacyStorage, ruleManager: rm2 })
  assert.equal(migratedStore.loadSource.value, 'migrated')
  assert.equal(migratedStore.draft.activeRuleId, 'rm2026')
  assert.equal(migratedStore.derivedOperatorIdentity.value?.clientId, '1')
  assert.equal(migratedStore.draft.common.display.hudPresentation, 'custom')
  assert.equal(migratedStore.draft.common.display.f11Enabled, false)
  assert.equal(migratedStore.shouldAutoConnectMqttOnStartup.value, false)
  assert.equal(legacyStorage.getItem('bnguclient.competitionRule.v1'), 'rm2026')

  // 3. Offline save without confirmation -> still does not auto-connect on next boot
  migratedStore.updateMqttHost('10.20.30.40')
  migratedStore.updateMqttPort(1884)
  migratedStore.runtimeMqttPassword.value = 'top-secret'
  assert.equal(migratedStore.saveDraftOffline().ok, true)
  const rawAfterOffline = legacyStorage.getItem(SETUP_CONFIG_STORAGE_KEY)
  assert.ok(rawAfterOffline && !rawAfterOffline.includes('top-secret'))

  const rm3 = createCompetitionRuleManager({ storage: legacyStorage, persistLegacyKeys: false })
  const afterOffline = createSetupConfigStore({ storage: legacyStorage, ruleManager: rm3 })
  assert.equal(afterOffline.shouldAutoConnectMqttOnStartup.value, false)
  assert.equal(afterOffline.draft.common.mqtt.host, '10.20.30.40')
  assert.equal(afterOffline.draft.common.mqtt.port, 1884)

  // 4. Confirm config -> next startup restores and allows single MQTT auto-connect attempt
  assert.equal(afterOffline.confirmConfig().ok, true)
  const rm4 = createCompetitionRuleManager({ storage: legacyStorage, persistLegacyKeys: false })
  const confirmedBoot = createSetupConfigStore({ storage: legacyStorage, ruleManager: rm4 })
  assert.equal(confirmedBoot.loadSource.value, 'persisted-v1')
  assert.equal(confirmedBoot.savedConfig.confirmed, true)
  assert.equal(confirmedBoot.shouldAutoConnectMqttOnStartup.value, true)
  assert.equal(confirmedBoot.draft.activeRuleId, 'rm2026')
  assert.equal(confirmedBoot.derivedOperatorIdentity.value?.clientId, '1')
  assert.equal(confirmedBoot.runtimeMqttPassword.value, '')
})

test('wizard fixed 5-step order, free jumping, missing-identity MQTT blocking, and offline save', async () => {
  assert.deepEqual(
    WIZARD_STEPS.map(s => `${s.index}.${s.title}`),
    [
      '1.比赛规则',
      '2.操控位置与机器人身份',
      '3.MQTT 数据通信',
      '4.UDP 视频图传',
      '5.配置确认与连接状态'
    ]
  )

  const pinia = createPinia()
  setActivePinia(pinia)
  useDashboardStore()
  const storage = createMemoryStorage()
  const ruleManager = createCompetitionRuleManager({ storage, persistLegacyKeys: false })
  const setupStore = createSetupConfigStore({ storage, ruleManager })

  const events = []
  let exposed = null
  const scope = effectScope()
  scope.run(() =>
    SetupWizardDialog.setup(
      {
        visible: true,
        initialStep: 'rule',
        setupStore,
        ruleManager,
        codecOptions: [{ value: 'auto', label: '自动识别', disabled: false }],
        udpDecoderBackendLabel: '未启动',
        udpOutputResolutionLabel: '未就绪',
        udpRuntimePhase: 'idle',
        udpRuntimeLabel: '未启动',
        udpLastError: '',
        mqttActiveClientId: null
      },
      {
        emit: (event, payload) => events.push({ event, payload }),
        expose: value => {
          exposed = value
        }
      }
    )
  )

  try {
    // Free jumping across all 5 steps in arbitrary order
    for (const target of ['udp', 'mqtt', 'confirm', 'identity', 'rule', 'mqtt']) {
      exposed.goToStep(target)
      assert.equal(exposed.activeStep.value, target)
    }

    // Pre-fill MQTT & UDP without identity -> offline save succeeds, MQTT connect is blocked
    setupStore.updateMqttHost('10.1.2.3')
    setupStore.updateMqttPort(1885)
    setupStore.updateUdpDraft({ port: 3340, sourceHost: '10.1.2.99' })
    exposed.saveOffline()
    assert.equal(setupStore.savedConfig.common.mqtt.host, '10.1.2.3')
    assert.equal(setupStore.savedConfig.common.udp.port, 3340)
    assert.equal(setupStore.savedConfig.common.udp.sourceHost, '10.1.2.99')

    // Missing identity blocks MQTT connect with zero events
    exposed.requestMqttConnection()
    assert.equal(events.filter(e => e.event === 'connect-mqtt').length, 0)
    assert.ok(setupStore.mqttConnectMissingPreconditions.value.length > 0)

    // RMUC 2027 pending role still blocks MQTT connect
    setupStore.updateRuleField('team', 'red')
    setupStore.updateRuleField('roleKey', 'commander-pending')
    assert.equal(setupStore.derivedOperatorIdentity.value, null)
    exposed.requestMqttConnection()
    assert.equal(events.filter(e => e.event === 'connect-mqtt').length, 0)

    // Render Step 3 HTML to verify missing precondition notice and fixed step labels
    const app = createSSRApp({
      render: () =>
        h(SetupWizardDialog, {
          visible: true,
          initialStep: 'mqtt',
          setupStore,
          ruleManager,
          codecOptions: [{ value: 'auto', label: '自动识别', disabled: false }],
          udpDecoderBackendLabel: '未启动',
          udpOutputResolutionLabel: '未就绪',
          udpRuntimePhase: 'idle',
          udpRuntimeLabel: '未启动',
          udpLastError: '',
          mqttActiveClientId: null
        })
    })
    app.use(pinia)
    const html = await renderToString(app)
    for (const step of WIZARD_STEPS) {
      assert.ok(html.includes(step.title), `Expected step title ${step.title} in rendered wizard`)
    }
    assert.ok(html.includes('当前暂不可发起 MQTT 连接，缺少以下前置条件'))

    // Select a connectable RMUC 2027 role -> Client ID derived and MQTT connect unblocked
    setupStore.updateRuleField('roleKey', 'heavy-1')
    await nextTick()
    assert.equal(setupStore.derivedOperatorIdentity.value?.clientId, '1')
    exposed.requestMqttConnection()
    assert.equal(events.filter(e => e.event === 'connect-mqtt').length, 1)

    // The fallback text must remain useful when the clipboard is unavailable.
    setupStore.updateMqttUsername('private-user')
    setupStore.runtimeMqttPassword.value = 'private-password'
    await exposed.copyDiagnostics()
    assert.match(exposed.diagnosticText.value, /10\.1\.2\.3:1885/)
    assert.match(exposed.diagnosticText.value, /累计提交 未知/)
    assert.doesNotMatch(exposed.diagnosticText.value, /private-user|private-password/)
    setupStore.updateMqttBrokerUrl('mqtt://user:private-value@example.com:3333')
    assert.equal(setupStore.runtimeMqttPassword.value, '')
    await exposed.copyDiagnostics()
    assert.doesNotMatch(exposed.diagnosticText.value, /private-value/)
  } finally {
    scope.stop()
  }
})

test('UDP is independent of MQTT host, passes validated snapshot, and distinguishes listening / waiting-first-frame / streaming / error phases', async () => {
  setActivePinia(createPinia())
  useDashboardStore()
  const storage = createMemoryStorage()
  const ruleManager = createCompetitionRuleManager({ storage, persistLegacyKeys: false })
  const setupStore = createSetupConfigStore({ storage, ruleManager })

  // Set UDP sourceHost explicitly, then edit MQTT host -> UDP sourceHost must NOT change
  setupStore.updateUdpDraft({ port: 3348, sourceHost: '192.168.88.50', codec: 'h265', renderer: 'mjpeg' })
  setupStore.updateMqttHost('10.99.0.1')
  assert.equal(setupStore.draft.common.udp.sourceHost, '192.168.88.50')

  // Save valid config before testing UDP runtime states
  assert.equal(setupStore.saveDraftOffline().ok, true)

  // Even without operator identity, UDP snapshot is valid and independently testable
  assert.equal(setupStore.derivedOperatorIdentity.value, null)
  const snapRes = setupStore.buildValidatedUdpSnapshot()
  assert.equal(snapRes.ok, true)
  assert.equal(Object.isFrozen(snapRes.snapshot), true)

  const receivedStartConfigs = []
  let statsCallback = null
  let shouldFailStart = false
  globalThis.window = {
    devicePixelRatio: 1,
    localStorage: storage,
    addEventListener: () => {},
    removeEventListener: () => {},
    api: {
      udpStream: {
        getDecodeCapabilities: async () => ({
          nativeVideoAvailable: true,
          backendFfmpegAvailable: true
        }),
        setNativeViewport: async () => {},
        onFrame: async () => () => {},
        onStats: cb => {
          statsCallback = cb
          return () => {}
        },
        start: async cfg => {
          receivedStartConfigs.push(cfg)
          if (shouldFailStart) {
            return { success: false, error: 'UDP 端口已被占用' }
          }
          return { success: true, mjpegStreamUrl: 'http://127.0.0.1:19001/stream.mjpeg' }
        },
        stop: async () => ({ success: true }),
        getStatus: async () => ({ running: true })
      }
    }
  }

  const scope = effectScope()
  const video = scope.run(() => useCockpitVideo())
  try {
    video.bindElements({
      videoEl: { srcObject: null, src: '', poster: '', loop: false, play: async () => {} },
      udpCanvasEl: { width: 0, height: 0, getContext: () => ({ drawImage: () => {} }) },
      udpMjpegImageEl: { naturalWidth: 1920, naturalHeight: 1080 },
      videoAreaEl: { getBoundingClientRect: () => ({ x: 0, y: 0, width: 1280, height: 720 }) }
    })

    assert.equal(video.udpRuntimePhase.value, 'idle')

    // Start UDP with validated snapshot -> listening (port bound, 0 packets yet)
    await video.startUdpWithSnapshot(snapRes.snapshot)
    assert.equal(receivedStartConfigs.length, 1)
    assert.equal(receivedStartConfigs[0].port, 3348)
    assert.equal(receivedStartConfigs[0].sourceHost, '192.168.88.50')
    assert.equal(video.udpRuntimePhase.value, 'listening')
    assert.match(video.udpRuntimeLabel.value, /端口已监听/)

    // UDP packets arrive but first frame not yet decoded -> waiting-first-frame
    statsCallback?.({
      fps: 0,
      bytesPerSecond: 120000,
      stats: { totalBytes: 65536, receivedFrames: 0, decoderBackend: 'gpu-ffmpeg' }
    })
    assert.equal(video.udpRuntimePhase.value, 'waiting-first-frame')
    assert.match(video.udpRuntimeLabel.value, /等待首帧/)

    // First frame arrives -> streaming
    video.handleMjpegStreamLoad({ target: { naturalWidth: 1920, naturalHeight: 1080 } })
    statsCallback?.({
      fps: 59,
      bytesPerSecond: 400000,
      stats: { receivedFrames: 30, outputWidth: 1920, outputHeight: 1080, decoderBackend: 'gpu-ffmpeg' }
    })
    assert.equal(video.udpRuntimePhase.value, 'streaming')
    assert.match(video.udpRuntimeLabel.value, /有画面/)

    // A frozen decoder retains its dimensions. Incoming bytes alone cannot prove live video.
    const stale = Date.now() - 4500
    statsCallback({ fps: 0, stats: { lastFrameTime: stale, receivedFrames: 30, totalBytes: 190000 } })
    assert.equal(video.udpRuntimePhase.value, 'stalled')
    assert.match(video.udpRuntimeLabel.value, /中断/)
    statsCallback({ fps: 30, stats: { lastFrameTime: Date.now(), receivedFrames: 31 } })
    assert.equal(video.udpRuntimePhase.value, 'streaming')

    // Simulate late IPC completion after a new stream has already started.
    const backend = globalThis.window.api.udpStream
    const stopOriginal = backend.stop
    let finishStop
    backend.stop = () => new Promise(resolve => { finishStop = resolve })
    const stopping = video.stopUdpStream()
    backend.stop = stopOriginal
    await video.startUdpWithSnapshot(snapRes.snapshot)
    finishStop({ success: true })
    await stopping
    assert.equal(video.udpRuntimePhase.value, 'listening')
    assert.equal(video.activeUdpSnapshot.value.port, 3348)
    assert.equal(video.wasConnected.value, true)

    // Runtime start error -> error phase with displayable reason, while saved config stays intact
    await video.stopUdpStream()
    assert.equal(video.wasConnected.value, false)
    assert.equal(video.udpStats.value.receivedFrames, 0)
    assert.equal(video.udpStats.value.lastFrameTime, 0)
    assert.equal(video.activeUdpSnapshot.value, null)
    assert.equal(video.udpRuntimePhase.value, 'idle')
    shouldFailStart = true
    await video.startUdpWithSnapshot(snapRes.snapshot)
    assert.equal(video.udpRuntimePhase.value, 'error')
    assert.match(video.udpRuntimeLabel.value, /运行错误/)
    assert.match(video.udpLastError.value, /端口已被占用/)
    shouldFailStart = false

    // Keep the auto preference across a late native failure and a reconnect.
    const autoSnapshot = { ...snapRes.snapshot, codec: 'auto', renderer: 'auto' }
    const startOriginal = backend.start
    backend.start = async cfg => {
      receivedStartConfigs.push(cfg)
      return { success: true, renderer: 'native' }
    }
    await video.startUdpWithSnapshot(autoSnapshot)
    assert.equal(receivedStartConfigs.at(-1).renderer, 'auto')
    assert.equal(receivedStartConfigs.at(-1).codec, 'h265')
    assert.equal(video.udpNativeActive.value, true)
    assert.equal(video.udpBackendMjpegActive.value, false)
    await video.stopUdpStream()
    backend.getStatus = async () => ({ running: true, mjpegStreamUrl: 'http://127.0.0.1:19001/udp.mjpg' })
    await video.startUdpWithSnapshot(autoSnapshot)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(video.udpNativeActive.value, false)
    assert.equal(video.udpBackendMjpegActive.value, true)
    assert.equal(video.activeUdpSnapshot.value.renderer, 'auto')
    await video.stopUdpStream()
    backend.getStatus = async () => ({ running: true })
    await video.startUdpWithSnapshot(autoSnapshot)
    assert.equal(video.udpNativeActive.value, true)
    await video.stopUdpStream()
    backend.start = startOriginal

    const setViewport = backend.setNativeViewport
    // Construct the fixture outside the bundled callback. Otherwise each
    // expected stack trace contains the entire inlined application data URL.
    const viewportError = new Error('test viewport failure')
    backend.setNativeViewport = async () => { throw viewportError }
    await video.startUdpWithSnapshot(autoSnapshot)
    assert.equal(receivedStartConfigs.at(-1).renderer, 'mjpeg')
    assert.equal(video.udpBackendMjpegActive.value, true)
    assert.equal(video.activeUdpSnapshot.value.renderer, 'auto')
    await video.stopUdpStream()
    const calls = receivedStartConfigs.length
    await video.startUdpWithSnapshot({ ...autoSnapshot, renderer: 'native' })
    assert.equal(receivedStartConfigs.length, calls)
    assert.equal(video.udpRuntimePhase.value, 'error')
    assert.match(video.udpLastError.value, /test viewport failure/)
    backend.setNativeViewport = setViewport

    backend.getStatus = async () => ({ running: false })
    await video.startUdpWithSnapshot(snapRes.snapshot)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(video.udpRuntimePhase.value, 'error')
    assert.match(video.udpLastError.value, /接收已停止/)
    assert.equal(setupStore.savedConfig.common.udp.port, 3348)
    assert.equal(setupStore.savedConfig.common.udp.sourceHost, '192.168.88.50')
  } finally {
    video.dispose()
    scope.stop()
    delete globalThis.window
  }
})

test('season switch restores per-rule identity, partially invalidates only affected steps, preserves common config, and guards stale async epochs', () => {
  const storage = createMemoryStorage()
  const ruleManager = createCompetitionRuleManager({ storage, persistLegacyKeys: false })
  const setupStore = createSetupConfigStore({ storage, ruleManager })

  // Configure RMUC 2027 + common MQTT/UDP/display
  setupStore.updateRuleField('team', 'red')
  setupStore.updateRuleField('roleKey', 'heavy-1')
  setupStore.updateMqttHost('10.8.0.5')
  setupStore.updateMqttPort(1885)
  setupStore.updateUdpDraft({ port: 3355, sourceHost: '10.8.0.66', codec: 'mjpeg' })
  setupStore.updateDisplayDraft({ videoZoom: 1.5, hudPresentation: 'custom' })
  assert.equal(setupStore.confirmConfig().ok, true)

  const epochBeforeSwitch = setupStore.configEpoch.value
  assert.equal(setupStore.isConfigEpochCurrent(epochBeforeSwitch), true)

  // Switch to RMUC 2026 (no saved position yet) -> only identity / mqtt / confirm invalidated; rule & udp remain valid
  assert.equal(setupStore.selectRule('rm2026'), true)
  assert.equal(setupStore.isConfigEpochCurrent(epochBeforeSwitch), false)
  assert.equal(setupStore.stepStates.value.rule.valid, true)
  assert.equal(setupStore.stepStates.value.udp.valid, true)
  assert.equal(setupStore.stepStates.value.identity.valid, false)
  assert.equal(setupStore.stepStates.value.mqtt.missingPreconditions.length > 0, true)
  assert.equal(setupStore.canConnectMqtt.value, false)

  // Common MQTT, UDP, display preferences preserved untouched
  assert.equal(setupStore.draft.common.mqtt.host, '10.8.0.5')
  assert.equal(setupStore.draft.common.mqtt.port, 1885)
  assert.equal(setupStore.draft.common.udp.port, 3355)
  assert.equal(setupStore.draft.common.udp.sourceHost, '10.8.0.66')
  assert.equal(setupStore.draft.common.display.videoZoom, 1.5)
  assert.equal(setupStore.draft.common.display.hudPresentation, 'custom')

  // Save RMUC 2026 identity, then switch back to RMUC 2027 -> RMUC 2027 identity is restored
  setupStore.updateRuleField('team', 'blue')
  setupStore.updateRuleField('roleKey', 'infantry-3')
  assert.equal(setupStore.derivedOperatorIdentity.value?.clientId, '103')
  assert.equal(setupStore.saveDraftOffline().ok, true)

  setupStore.selectRule('rm2027')
  assert.equal(setupStore.derivedOperatorIdentity.value?.clientId, '1')
  assert.equal(setupStore.canConnectMqtt.value, true)
})

test('registering a third test rule renders wizard identity and custom-settings options with zero wizard changes', async () => {
  // Confirm renderer & wizard have zero hardcoded rule IDs
  const rendererSrc = read('src/ui/setup/RuleConfigSchemaRenderer.vue')
  const wizardSrc = read('src/ui/setup/SetupWizardDialog.vue')
  assert.doesNotMatch(rendererSrc, /rm2026|rm2027/)
  assert.doesNotMatch(wizardSrc, /rm2026|rm2027/)

  const pinia = createPinia()
  setActivePinia(pinia)
  useDashboardStore()
  const storage = createMemoryStorage()
  const ruleManager = createCompetitionRuleManager({ storage, persistLegacyKeys: false })

  const thirdSlots = [
    {
      roleKey: 'aerial-2028',
      roleLabel: '空中2028',
      robotType: 'Aerial',
      redRobotId: 601,
      blueRobotId: 701,
      connectable: true
    },
    {
      roleKey: 'radar-pending',
      roleLabel: '雷达（待定）',
      robotType: 'Radar',
      redRobotId: null,
      blueRobotId: null,
      connectable: false,
      pendingVerification: true,
      pendingReason: '2028 雷达协议待确认'
    }
  ]
  const thirdViewableRobots = [
    { name: '红方空中2028', id: 601, type: 'Aerial', team: 'red', roleLabel: '空中2028' },
    { name: '蓝方空中2028', id: 701, type: 'Aerial', team: 'blue', roleLabel: '空中2028' }
  ]
  const parseThirdClientId = raw => (raw === '601' ? 601 : raw === '701' ? 701 : null)
  const thirdSchema = createCompetitionRuleConfigSchema({
    ruleId: 'rm2028-test',
    ruleLabel: 'RMUC 2028 测试规则',
    operatorRoleSlots: thirdSlots,
    viewableRobots: thirdViewableRobots,
    parseClientId: parseThirdClientId,
    extraGroups: [
      {
        id: 'rm2028-extra-identity',
        title: '2028 战术配置',
        section: 'wizard',
        wizardStep: 'identity'
      },
      {
        id: 'rm2028-custom-opt',
        title: '2028 规则自定义选项',
        section: 'custom-settings'
      }
    ],
    extraFields: [
      {
        key: 'tacticalPreset',
        label: '战术预设档位',
        type: 'select',
        group: 'rm2028-extra-identity',
        section: 'wizard',
        wizardStep: 'identity',
        required: false,
        defaultValue: 'balanced',
        options: [
          { value: 'balanced', label: '均衡战术' },
          { value: 'aggressive', label: '强攻战术' }
        ]
      },
      {
        key: 'showCustomTacticalHud',
        label: '显示 2028 战术能量条',
        description: '第三套测试规则声明的可选显示开关',
        type: 'boolean',
        group: 'rm2028-custom-opt',
        section: 'custom-settings',
        required: false,
        defaultValue: true
      }
    ]
  })

  const baseRule = ruleManager.getRule('rm2027')
  ruleManager.registerRule({
    ...baseRule,
    id: 'rm2028-test',
    label: 'RMUC 2028 测试规则',
    operatorRoleSlots: thirdSlots,
    viewableRobots: thirdViewableRobots,
    parseClientId: parseThirdClientId,
    configSchema: thirdSchema
  })

  try {
    const setupStore = createSetupConfigStore({ storage, ruleManager })
    setupStore.selectRule('rm2028-test')
    setupStore.updateRuleField('team', 'red')
    setupStore.updateRuleField('roleKey', 'aerial-2028')
    assert.equal(setupStore.derivedOperatorIdentity.value?.clientId, '601')

    // Render SetupWizardDialog (Step 1 + Step 2) via Vue SSR
    const wizardApp = createSSRApp({
      render: () =>
        h(SetupWizardDialog, {
          visible: true,
          initialStep: 'identity',
          setupStore,
          ruleManager,
          codecOptions: [{ value: 'auto', label: '自动识别', disabled: false }],
          udpDecoderBackendLabel: '未启动',
          udpOutputResolutionLabel: '未就绪',
          udpRuntimePhase: 'idle',
          udpRuntimeLabel: '未启动',
          udpLastError: '',
          mqttActiveClientId: null
        })
    })
    wizardApp.use(pinia)
    const wizardHtml = await renderToString(wizardApp)
    assert.ok(wizardHtml.includes('RMUC 2028 测试规则'))
    assert.ok(wizardHtml.includes('空中2028'))
    assert.ok(wizardHtml.includes('雷达（待定）'))
    assert.ok(wizardHtml.includes('战术预设档位'))
    assert.ok(wizardHtml.includes('value="601"'))

    // Render Custom Settings section via RuleConfigSchemaRenderer
    const customApp = createSSRApp({
      render: () =>
        h(RuleConfigSchemaRenderer, {
          schema: thirdSchema,
          modelValue: setupStore.activeRuleSchemaValues.value,
          section: 'custom-settings'
        })
    })
    customApp.use(pinia)
    const customHtml = await renderToString(customApp)
    assert.ok(customHtml.includes('显示 2028 战术能量条'))
    assert.ok(customHtml.includes('2028 规则自定义选项'))
  } finally {
    ruleManager.unregisterRule('rm2028-test')
  }
})

test('holding key while opening Custom Settings (Esc) or Setup Wizard (P) emits neutral, stays disarmed on close, and resumes on manual re-arm', async () => {
  // Structural checks for mutual exclusion, clickable triggers, Esc priority, and F8/F10/F11 preservation
  const appSrc = read('src/app/App.vue')
  const settingsSrc = read('src/pages/Settings.vue')
  assert.match(appSrc, /store\.isSettingsVisible = false/)
  assert.match(appSrc, /openSetupWizard/)
  assert.match(appSrc, /openMenu\('settings'\)/)
  assert.match(appSrc, /isRecordingHotkey/)
  assert.match(appSrc, /event\.key === 'F10'/)
  assert.match(settingsSrc, /recordingHotkeyAction\.value/)
  assert.match(settingsSrc, /F11_STORAGE_KEY/)

  const tick = () => new Promise(resolve => setImmediate(resolve))
  const storage = createMemoryStorage()
  globalThis.window = {
    localStorage: storage,
    addEventListener: () => {},
    removeEventListener: () => {}
  }

  setActivePinia(createPinia())
  const store = useDashboardStore()
  const connectionStore = useConnectionStore()
  const interactionBlocked = ref(false)
  const workbenchMode = ref(false)
  const contextMenu = ref({ visible: false, x: 0, y: 0, type: 'create', target: '' })
  const renameModal = reactive({ visible: false, targetId: '', currentTitle: '', newTitle: '' })
  const isAssemblyMenuOpen = ref(false)
  const isDartTargeting = ref(false)

  let backendRevision = 1
  let backendSessionId = 1
  let currentClientId = '1'
  const published = []

  const ruleManager = createCompetitionRuleManager({ storage, persistLegacyKeys: false })
  ruleManager.selectOperatorPosition('red', 'heavy-1')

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

  const controlRule = createActiveCompetitionControlRule(ruleManager)
  const controlOutput = createClientControlOutput(controlRule, {
    sessionController,
    ruleManager,
    publishRaw: async (topic, payload) => {
      published.push({ topic, decoded: kmSchema2027.decode(payload) })
      return true
    }
  })

  let captured = false
  const scope = effectScope()
  const input = scope.run(() =>
    useCockpitInput({
      interactionBlocked,
      workbenchMode,
      isRenameModalVisible: computed(() => renameModal.visible),
      isContextMenuVisible: computed(() => contextMenu.value.visible),
      isAssemblyMenuOpen,
      isDartTargeting,
      dismissRenameModal: () => false,
      dismissContextMenu: () => false,
      dismissRobotActionOverlay: () => false,
      exitCapture: () => {
        if (captured) {
          captured = false
          input.handleCaptureChange(false)
        }
      },
      onZoomIn: () => {},
      onZoomOut: () => {},
      onZoomReset: () => false,
      controlOutput,
      sessionController,
      ruleManager
    })
  )

  const stopSync = sessionController.onConnectionStateChange(snapshot => {
    store.mqttStatus = snapshot.status
    connectionStore.connected = snapshot.connected
    connectionStore.activeClientId = snapshot.activeClientId
  })

  try {
    await sessionController.connect({ host: '127.0.0.1', port: 3333 })

    // A. Hold KeyW -> open Custom Settings (Esc / interactionBlocked = true) -> neutral emitted, stays disarmed on close, manual re-arm resumes
    assert.equal(input.armControl(), true)
    captured = true
    input.handleCaptureChange(true)
    input.handleRoboControlFrame({ ...neutralOperatorInput(), pressedKeys: ['KeyW'] })
    await tick()
    assert.equal(published.length, 1)
    assert.equal(published[0].decoded.keyboardValue, 1)

    interactionBlocked.value = true
    await tick()
    assert.equal(input.controlArmed.value, false)
    assert.equal(published.length, 2)
    assert.equal(published[1].decoded.keyboardValue, 0)

    // Still holding KeyW while Custom Settings open -> blocked
    input.handleRoboControlFrame({ ...neutralOperatorInput(), pressedKeys: ['KeyW'] })
    await tick()
    assert.equal(published.length, 2)

    // Close Custom Settings -> remains disarmed
    interactionBlocked.value = false
    await tick()
    assert.equal(input.controlArmed.value, false)
    input.handleRoboControlFrame({ ...neutralOperatorInput(), pressedKeys: ['KeyW'] })
    await tick()
    assert.equal(published.length, 2)

    // Manual re-arm -> resumes sending new frames
    assert.equal(input.armControl(), true)
    captured = true
    input.handleCaptureChange(true)
    input.handleRoboControlFrame({ ...neutralOperatorInput(), pressedKeys: ['KeyD'] })
    await tick()
    assert.equal(published.length, 3)
    assert.equal(published[2].decoded.keyboardValue, 8)

    // B. Hold KeyD -> press P (toggleSettings) to open Setup Wizard -> neutral emitted, stays disarmed on close, manual re-arm resumes
    input.handleKeyDown({ code: 'KeyP', keyCode: 80, target: null, preventDefault() {} })
    await tick()
    assert.equal(store.isSettingsVisible, true)
    assert.equal(input.controlArmed.value, false)
    assert.equal(published.length, 4)
    assert.equal(published[3].decoded.keyboardValue, 0)

    // Close Setup Wizard via P -> still disarmed
    input.handleKeyDown({ code: 'KeyP', keyCode: 80, target: null, preventDefault() {} })
    await tick()
    assert.equal(store.isSettingsVisible, false)
    assert.equal(input.controlArmed.value, false)
    input.handleRoboControlFrame({ ...neutralOperatorInput(), pressedKeys: ['KeyA'] })
    await tick()
    assert.equal(published.length, 4)

    // Manual re-arm -> resumes sending new frames
    assert.equal(input.armControl(), true)
    captured = true
    input.handleCaptureChange(true)
    input.handleRoboControlFrame({ ...neutralOperatorInput(), pressedKeys: ['KeyA'] })
    await tick()
    assert.equal(published.length, 5)
    assert.equal(published[4].decoded.keyboardValue, 4)

    // C. Esc priority: hotkey recording cancels BEFORE closing Setup Wizard
    store.isSettingsVisible = true
    input.startHotkeyRecording('toggleSettings')
    assert.equal(input.recordingHotkeyAction.value, 'toggleSettings')
    assert.equal(input.dismissOverlay(), true)
    assert.equal(input.recordingHotkeyAction.value, null)
    assert.equal(store.isSettingsVisible, true)
    assert.equal(input.dismissOverlay(), true)
    assert.equal(store.isSettingsVisible, false)
  } finally {
    stopSync()
    await sessionController.disconnect()
    input.dispose()
    scope.stop()
    delete globalThis.window
  }
})
