import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const bundle = await build({
  stdin: {
    contents: `
      export { createPinia, setActivePinia } from 'pinia'
      export { effectScope } from 'vue'
      export { useDashboardStore } from '../src/state/ui/dashboard'
      export { useCockpitVideo } from '../src/ui/cockpit/useCockpitVideo'
      export {
        BUILTIN_COMPETITION_RULES,
        COMPETITION_RULE_STORAGE_KEY,
        OPERATOR_POSITIONS_STORAGE_KEY,
        createCompetitionRuleManager
      } from '../src/app/competitionRules'
      export {
        SETUP_CONFIG_RAW_BACKUP_KEY,
        SETUP_CONFIG_STORAGE_KEY,
        WIZARD_STEPS,
        createSetupConfigStore
      } from '../src/app/setupConfigStore'
      export {
        deriveUdpRuntimePhase,
        resolveUdpSnapshot
      } from '../src/communication/udp/udpEndpoint'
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
  createPinia,
  setActivePinia,
  effectScope,
  useDashboardStore,
  useCockpitVideo,
  BUILTIN_COMPETITION_RULES,
  COMPETITION_RULE_STORAGE_KEY,
  OPERATOR_POSITIONS_STORAGE_KEY,
  createCompetitionRuleManager,
  SETUP_CONFIG_RAW_BACKUP_KEY,
  SETUP_CONFIG_STORAGE_KEY,
  WIZARD_STEPS,
  createSetupConfigStore,
  deriveUdpRuntimePhase,
  resolveUdpSnapshot
} = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`
)

function createMemoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial))
  return {
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)) },
    removeItem: key => { data.delete(key) },
    snapshot: () => Object.fromEntries(data.entries())
  }
}

test('wizard step order is fixed and fresh install does not auto-connect MQTT until confirmed', () => {
  assert.deepEqual(
    WIZARD_STEPS.map(s => s.key),
    ['rule', 'identity', 'mqtt', 'udp', 'confirm']
  )

  const storage = createMemoryStorage()
  const ruleManager = createCompetitionRuleManager({
    storage,
    rules: { ...BUILTIN_COMPETITION_RULES },
    persistLegacyKeys: false
  })
  const setup = createSetupConfigStore({ storage, ruleManager })

  assert.equal(setup.loadSource.value, 'fresh')
  assert.equal(setup.shouldAutoConnectMqttOnStartup.value, false)
  assert.equal(setup.canConnectMqtt.value, false)
  assert.equal(setup.canStartUdp.value, true)
  assert.ok(setup.mqttConnectMissingPreconditions.value.length > 0)
})

test('failed writes preserve the saved configuration and the editable draft', () => {
  const storage = createMemoryStorage()
  const ruleManager = createCompetitionRuleManager({ storage, persistLegacyKeys: false })
  const setup = createSetupConfigStore({ storage, ruleManager })
  setup.updateRuleField('roleKey', 'heavy-1')
  setup.updateMqttPort(1884)
  assert.equal(setup.saveDraftOffline().ok, true)
  const original = storage.getItem(SETUP_CONFIG_STORAGE_KEY)
  const save = storage.setItem
  storage.setItem = () => { throw new Error('quota exceeded') }
  setup.updateMqttPort(1885)
  assert.equal(setup.saveDraftOffline().ok, false)
  assert.equal(setup.confirmConfig().ok, false)
  assert.equal(setup.savedConfig.common.mqtt.port, 1884)
  assert.equal(setup.draft.common.mqtt.port, 1885)
  assert.equal(setup.hasUnsavedChanges.value, true)
  assert.equal(setup.shouldAutoConnectMqttOnStartup.value, false)
  assert.equal(storage.getItem(SETUP_CONFIG_STORAGE_KEY), original)
  storage.setItem = save
  assert.equal(setup.confirmConfig().ok, true)
  assert.equal(JSON.parse(storage.getItem(SETUP_CONFIG_STORAGE_KEY)).common.mqtt.port, 1885)
})

test('restricted storage keeps the wizard usable without claiming a successful save', () => {
  const broken = { ...createMemoryStorage(), getItem() { throw new Error('access denied') } }
  for (const storage of [broken, null]) {
    const ruleManager = createCompetitionRuleManager({ storage, persistLegacyKeys: false })
    const setup = createSetupConfigStore({ storage, ruleManager })
    assert.equal(setup.shouldAutoConnectMqttOnStartup.value, false)
    assert.equal(setup.saveDraftOffline().ok, false)
    assert.ok(setup.recoveryNotices.value.some(n => n.code === 'storage-unavailable'))
  }
})

test('damaged saved endpoint, identity or confirmation cannot silently select a connection', () => {
  const storage = createMemoryStorage()
  const fresh = () => createSetupConfigStore({ storage,
    ruleManager: createCompetitionRuleManager({ storage, persistLegacyKeys: false }) })
  const setup = fresh()
  setup.updateRuleField('roleKey', 'heavy-1')
  setup.updateMqttPort(1885)
  assert.equal(setup.confirmConfig().ok, true)
  const good = storage.getItem(SETUP_CONFIG_STORAGE_KEY)
  for (const mutate of [
    cfg => { cfg.common.mqtt = {} },
    cfg => { cfg.common.mqtt.port = 3333 },
    cfg => { cfg.common.mqtt.host = '192.168.0.5' },
    cfg => { cfg.confirmed = 'false' },
    cfg => { cfg.byRule.rm2027.team = 'blue' },
    cfg => { delete cfg.byRule.rm2027.confirmedPosition }
  ]) {
    const cfg = JSON.parse(good)
    mutate(cfg)
    storage.setItem(SETUP_CONFIG_STORAGE_KEY, JSON.stringify(cfg))
    const restored = fresh()
    assert.equal(restored.shouldAutoConnectMqttOnStartup.value, false, String(mutate))
    assert.equal(restored.savedConfig.confirmed, false)
  }
  storage.setItem(SETUP_CONFIG_STORAGE_KEY, good)
  const valid = fresh()
  assert.equal(valid.shouldAutoConnectMqttOnStartup.value, true)
  valid.updateMqttHost('10.0.0.7')
  assert.equal(valid.shouldAutoConnectMqttOnStartup.value, false)
})

test('legacy migration restores rule, valid positions, and preferences while keeping original keys and requiring manual confirmation', () => {
  const legacyRuleRaw = JSON.stringify({ ruleId: 'rm2026' })
  const legacyPosRaw = JSON.stringify({
    rm2026: {
      ruleId: 'rm2026',
      team: 'red',
      roleKey: 'infantry-3',
      roleLabel: '3 号步兵',
      robotType: 'infantry',
      robotId: 3,
      clientId: '3',
      displayLabel: '红方 3 号步兵'
    },
    rm2027: {
      ruleId: 'rm2027',
      team: 'red',
      roleKey: 'commander-pending',
      roleLabel: '指挥手（待验证）'
    }
  })

  const storage = createMemoryStorage({
    [COMPETITION_RULE_STORAGE_KEY]: legacyRuleRaw,
    [OPERATOR_POSITIONS_STORAGE_KEY]: legacyPosRaw,
    'bnguclient.hudPresentation': 'custom',
    'bnguclient.f11Enabled': '0',
    'bnguclient.debugMode': '1',
    'bnguclient.dashboard.videoZoom': '1.5'
  })

  const ruleManager = createCompetitionRuleManager({
    storage,
    rules: { ...BUILTIN_COMPETITION_RULES },
    persistLegacyKeys: false
  })
  const setup = createSetupConfigStore({ storage, ruleManager })

  assert.equal(setup.loadSource.value, 'migrated')
  assert.equal(setup.draft.activeRuleId, 'rm2026')
  assert.equal(setup.derivedOperatorIdentity.value?.clientId, '3')
  assert.equal(setup.draft.common.display.hudPresentation, 'custom')
  assert.equal(setup.draft.common.display.f11Enabled, false)
  assert.equal(setup.draft.common.display.debugMode, true)
  assert.equal(setup.draft.common.display.videoZoom, 1.5)
  // Must NOT auto-connect after migration until user explicitly confirms
  assert.equal(setup.shouldAutoConnectMqttOnStartup.value, false)
  // Clear recovery notices for migration and invalid 2027 pending role
  assert.ok(setup.recoveryNotices.value.some(n => n.code === 'migrated'))
  assert.ok(
    setup.recoveryNotices.value.some(
      n => n.code === 'invalid-operator-position' && n.ruleId === 'rm2027'
    )
  )
  // Original legacy keys MUST remain intact
  assert.equal(storage.getItem(COMPETITION_RULE_STORAGE_KEY), legacyRuleRaw)
  assert.equal(storage.getItem(OPERATOR_POSITIONS_STORAGE_KEY), legacyPosRaw)
})

test('corrupted v1 storage recovers safely with clear feedback and preserves raw backup on save', () => {
  const brokenRaw = '{not valid json!!!'
  const storage = createMemoryStorage({
    [SETUP_CONFIG_STORAGE_KEY]: brokenRaw
  })
  const ruleManager = createCompetitionRuleManager({
    storage,
    rules: { ...BUILTIN_COMPETITION_RULES },
    persistLegacyKeys: false
  })
  const setup = createSetupConfigStore({ storage, ruleManager })

  assert.equal(setup.loadSource.value, 'recovered')
  assert.equal(setup.shouldAutoConnectMqttOnStartup.value, false)
  assert.ok(setup.recoveryNotices.value.some(n => n.code === 'corrupted-json'))
  // Raw broken value is still untouched before user saves
  assert.equal(storage.getItem(SETUP_CONFIG_STORAGE_KEY), brokenRaw)

  // Once user saves offline, original corrupted record is archived in backup key
  assert.equal(setup.saveDraftOffline().ok, true)
  assert.equal(storage.getItem(SETUP_CONFIG_RAW_BACKUP_KEY), brokenRaw)
})

test('offline save allows pre-filling MQTT and UDP without identity, never persists password, and keeps MQTT host decoupled from UDP sourceHost', () => {
  const storage = createMemoryStorage()
  const ruleManager = createCompetitionRuleManager({
    storage,
    rules: { ...BUILTIN_COMPETITION_RULES },
    persistLegacyKeys: false
  })
  const setup = createSetupConfigStore({ storage, ruleManager })

  // Pre-fill MQTT + UDP before choosing Step 2 identity
  setup.updateMqttHost('192.168.10.25')
  setup.updateMqttPort(1885)
  setup.updateMqttUsername('pilot')
  setup.runtimeMqttPassword.value = 'super-secret-password'
  setup.updateUdpDraft({ port: 3336, codec: 'h265', renderer: 'mjpeg' })

  // MQTT host must NOT overwrite UDP sourceHost!
  assert.equal(setup.draft.common.udp.sourceHost, '')
  assert.equal(setup.draft.common.mqtt.brokerUrl, 'mqtt://192.168.10.25:1885')

  // Without identity: MQTT connect and confirm are blocked, UDP and offline save are allowed
  assert.equal(setup.canConnectMqtt.value, false)
  assert.equal(setup.canConfirmConfig.value, false)
  assert.equal(setup.canStartUdp.value, true)
  assert.equal(setup.canSaveOffline.value, true)

  const offlineRes = setup.saveDraftOffline()
  assert.equal(offlineRes.ok, true)
  const rawSaved = storage.getItem(SETUP_CONFIG_STORAGE_KEY)
  assert.ok(rawSaved)
  assert.doesNotMatch(rawSaved, /super-secret-password/)
  assert.doesNotMatch(rawSaved, /"password"/)

  // Reload in a fresh store instance -> restored offline parameters, still unconfirmed
  const reloadedManager = createCompetitionRuleManager({
    storage,
    rules: { ...BUILTIN_COMPETITION_RULES },
    persistLegacyKeys: false
  })
  const reloaded = createSetupConfigStore({ storage, ruleManager: reloadedManager })
  assert.equal(reloaded.draft.common.mqtt.brokerUrl, 'mqtt://192.168.10.25:1885')
  assert.equal(reloaded.draft.common.udp.port, 3336)
  assert.equal(reloaded.draft.common.udp.sourceHost, '')
  assert.equal(reloaded.shouldAutoConnectMqttOnStartup.value, false)

  // Now select valid identity and confirm -> next startup allows one MQTT auto-connect
  reloaded.updateRuleField('team', 'red')
  reloaded.updateRuleField('roleKey', 'heavy-1')
  assert.equal(reloaded.derivedOperatorIdentity.value?.clientId, '1')
  assert.equal(reloaded.canConnectMqtt.value, true)
  assert.equal(reloaded.confirmConfig().ok, true)

  const confirmedReload = createSetupConfigStore({
    storage,
    ruleManager: createCompetitionRuleManager({
      storage,
      rules: { ...BUILTIN_COMPETITION_RULES },
      persistLegacyKeys: false
    })
  })
  assert.equal(confirmedReload.loadSource.value, 'persisted-v1')
  assert.equal(confirmedReload.shouldAutoConnectMqttOnStartup.value, true)
  assert.equal(confirmedReload.derivedOperatorIdentity.value?.clientId, '1')
})

test('switching season preserves common MQTT/UDP/display, isolates per-rule identity, partially re-validates only identity/MQTT, and advances configEpoch', () => {
  const storage = createMemoryStorage()
  const ruleManager = createCompetitionRuleManager({
    storage,
    rules: { ...BUILTIN_COMPETITION_RULES },
    persistLegacyKeys: false
  })
  const setup = createSetupConfigStore({ storage, ruleManager })

  // Configure RM2027 with heavy-1 + custom MQTT + custom UDP + display
  setup.updateRuleField('team', 'red')
  setup.updateRuleField('roleKey', 'heavy-1')
  setup.updateMqttHost('10.0.0.5')
  setup.updateMqttPort(1884)
  setup.updateUdpDraft({ port: 4444, sourceHost: '10.0.0.99', codec: 'h265' })
  setup.updateDisplayDraft({ hudPresentation: 'custom', videoZoom: 2.0 })
  assert.equal(setup.confirmConfig().ok, true)

  const epochBeforeSwitch = setup.configEpoch.value
  assert.equal(setup.stepStates.value.identity.valid, true)
  assert.equal(setup.stepStates.value.udp.valid, true)

  // Switch to RM2026 (which has no saved identity yet)
  assert.equal(setup.selectRule('rm2026'), true)
  assert.equal(setup.isConfigEpochCurrent(epochBeforeSwitch), false)

  // Only identity & MQTT connect readiness are invalidated; common MQTT endpoint, UDP, and display stay intact!
  assert.equal(setup.stepStates.value.identity.valid, false)
  assert.equal(setup.canConnectMqtt.value, false)
  assert.equal(setup.stepStates.value.udp.valid, true)
  assert.equal(setup.canStartUdp.value, true)
  assert.equal(setup.draft.common.mqtt.brokerUrl, 'mqtt://10.0.0.5:1884')
  assert.equal(setup.draft.common.udp.port, 4444)
  assert.equal(setup.draft.common.udp.sourceHost, '10.0.0.99')
  assert.equal(setup.draft.common.display.hudPresentation, 'custom')
  assert.equal(setup.draft.common.display.videoZoom, 2.0)

  // Switch back to RM2027 -> restores RM2027 identity automatically
  assert.equal(setup.selectRule('rm2027'), true)
  assert.equal(setup.derivedOperatorIdentity.value?.clientId, '1')
  assert.equal(setup.stepStates.value.identity.valid, true)
  assert.equal(setup.canConnectMqtt.value, true)
})

test('UDP validation produces immutable snapshot, rejects invalid config, and useCockpitVideo uses snapshot and reports distinct runtime phases', async () => {
  assert.equal(resolveUdpSnapshot({ port: 0 }).ok, false)
  assert.equal(resolveUdpSnapshot({ sourceHost: 'bad host' }).ok, false)
  for (const addr of ['localhost', 'video.local', '::1', 'fe80::1']) {
    assert.equal(resolveUdpSnapshot({ sourceHost: addr }).ok, false, addr)
    assert.equal(resolveUdpSnapshot({ host: addr }).ok, false, addr)
  }
  assert.equal(resolveUdpSnapshot({ codec: 'mjpeg', renderer: 'native' }).ok, false)

  const snapRes = resolveUdpSnapshot({
    host: '0.0.0.0',
    sourceHost: '',
    port: 3336,
    bufferSize: 1048576,
    codec: 'h265',
    renderer: 'mjpeg'
  })
  assert.equal(snapRes.ok, true)
  assert.equal(Object.isFrozen(snapRes.snapshot), true)

  // Verify phase transitions
  assert.equal(
    deriveUdpRuntimePhase({ udpStreamStatus: 'disconnected', udpStats: {}, videoSize: { width: 0, height: 0 }, videoStatus: '' }),
    'idle'
  )
  assert.equal(
    deriveUdpRuntimePhase({ udpStreamStatus: 'connecting', udpStats: {}, videoSize: { width: 0, height: 0 }, videoStatus: '' }),
    'starting'
  )
  assert.equal(
    deriveUdpRuntimePhase({ udpStreamStatus: 'connected', udpStats: { totalBytes: 0, receivedFrames: 0 }, videoSize: { width: 0, height: 0 }, videoStatus: '等待首帧...' }),
    'listening'
  )
  assert.equal(
    deriveUdpRuntimePhase({ udpStreamStatus: 'connected', udpStats: { totalBytes: 1024, receivedFrames: 0, decoderWaitingKeyframe: true }, videoSize: { width: 0, height: 0 }, videoStatus: '等待首帧...' }),
    'waiting-first-frame'
  )
  assert.equal(
    deriveUdpRuntimePhase({ udpStreamStatus: 'connected', udpStats: { totalBytes: 4096, receivedFrames: 10, outputWidth: 1920, outputHeight: 1080 }, videoSize: { width: 1920, height: 1080 }, videoStatus: '' }),
    'streaming'
  )
  assert.equal(
    deriveUdpRuntimePhase({ udpStreamStatus: 'error', udpStats: {}, videoSize: { width: 0, height: 0 }, videoStatus: 'UDP 错误' }),
    'error'
  )

  // Verify useCockpitVideo passes the exact frozen snapshot even if store.udpConfig mutates mid-start
  let resolveCaps
  const startedConfigs = []
  let statsHandler = null
  globalThis.window = {
    devicePixelRatio: 1,
    localStorage: createMemoryStorage(),
    addEventListener: () => {},
    removeEventListener: () => {},
    api: {
      udpStream: {
        getDecodeCapabilities: () => new Promise(r => { resolveCaps = r }),
        onFrame: async () => () => {},
        onStats: cb => { statsHandler = cb; return () => {} },
        start: async cfg => {
          startedConfigs.push(cfg)
          return { success: true, mjpegStreamUrl: 'http://127.0.0.1:19001/stream.mjpeg' }
        },
        stop: async () => ({ success: true }),
        getStatus: async () => ({ running: true })
      }
    }
  }

  setActivePinia(createPinia())
  const store = useDashboardStore()
  const scope = effectScope()
  const video = scope.run(() => useCockpitVideo())

  try {
    video.bindElements({
      videoEl: { srcObject: null, src: '', poster: '', loop: false, play: async () => {} },
      udpCanvasEl: { width: 0, height: 0, getContext: () => ({ drawImage: () => {} }) },
      udpMjpegImageEl: { naturalWidth: 0, naturalHeight: 0 },
      videoAreaEl: { getBoundingClientRect: () => ({ x: 0, y: 0, width: 1280, height: 720 }) }
    })

    const startPromise = video.startUdpWithSnapshot(snapRes.snapshot)
    while (!resolveCaps) {
      await new Promise(r => setImmediate(r))
    }
    // Mutate store.udpConfig while startup is mid-flight -> snapshot must win!
    store.udpConfig = { ...store.udpConfig, port: 9999, sourceHost: '1.2.3.4' }
    resolveCaps({ nativeVideoAvailable: false, backendFfmpegAvailable: true })
    await startPromise

    assert.equal(startedConfigs.length, 1)
    assert.equal(startedConfigs[0].port, 3336)
    assert.equal(startedConfigs[0].sourceHost, '')
    assert.equal(video.udpRuntimePhase.value, 'listening')

    // Packet arrives before output frame -> waiting-first-frame
    statsHandler?.({ stats: { totalBytes: 2048, receivedFrames: 0, decoderWaitingKeyframe: true } })
    assert.equal(video.udpRuntimePhase.value, 'waiting-first-frame')

    // First frame decoded -> streaming
    statsHandler?.({ fps: 30, stats: { totalBytes: 8192, receivedFrames: 5, outputWidth: 1280, outputHeight: 720, decoderBackend: 'internal-ffmpeg' } })
    assert.equal(video.udpRuntimePhase.value, 'streaming')
  } finally {
    video.dispose()
    scope.stop()
    delete globalThis.window
  }
})
