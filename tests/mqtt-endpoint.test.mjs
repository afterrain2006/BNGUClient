import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { compileScript, parse } from 'vue/compiler-sfc'

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

let tauriInvokeCalls = []
const bundle = await build({
  stdin: {
    contents: `
      export {
        DEFAULT_MQTT_BROKER_URL,
        DEFAULT_MQTT_HOST,
        DEFAULT_MQTT_PORT,
        formatMqttBrokerUrl,
        parseMqttBrokerUrl,
        resolveMqttEndpoint,
        validateMqttHost,
        validateMqttPort
      } from '../src/communication/mqtt/mqttEndpoint'
      export { mqttAdapter } from '../src/communication/mqtt/mqttAdapter'
      export { createMqttSessionController } from '../src/app/mqttSessionLifecycle'
      export { createCompetitionRuleManager } from '../src/app/competitionRules'
      export { createSetupConfigStore } from '../src/app/setupConfigStore'
      export { createPinia, setActivePinia } from 'pinia'
      export { effectScope, nextTick } from 'vue'
      export { useDashboardStore } from '../src/state'
      export { default as SetupWizardDialog } from '../src/ui/setup/SetupWizardDialog.vue'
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
      name: 'mqtt-settings-script',
      setup(buildObj) {
        buildObj.onLoad({ filter: /\.vue$/ }, ({ path }) => {
          if (!path.endsWith('SetupWizardDialog.vue')) {
            return { contents: 'export default {}', loader: 'js' }
          }
          const { descriptor } = parse(readFileSync(path, 'utf8'), { filename: path })
          return {
            contents: compileScript(descriptor, { id: 'mqtt-endpoint-test' }).content,
            loader: 'ts',
            resolveDir: fileURLToPath(new URL('../src/ui/setup/', import.meta.url))
          }
        })
      }
    },
    {
      name: 'mock-tauri-core',
      setup(buildObj) {
        buildObj.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({
          path: 'mock-tauri-core',
          namespace: 'mock'
        }))
        buildObj.onLoad({ filter: /^mock-tauri-core$/, namespace: 'mock' }, () => ({
          contents: `
            export async function invoke(cmd, args) {
              globalThis.__mqttEndpointTestInvokeCalls?.push({ cmd, args })
              return true
            }
          `,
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
  DEFAULT_MQTT_BROKER_URL,
  DEFAULT_MQTT_HOST,
  DEFAULT_MQTT_PORT,
  formatMqttBrokerUrl,
  parseMqttBrokerUrl,
  resolveMqttEndpoint,
  mqttAdapter,
  createMqttSessionController,
  createCompetitionRuleManager,
  createSetupConfigStore,
  createPinia,
  setActivePinia,
  effectScope,
  nextTick,
  useDashboardStore,
  SetupWizardDialog
} = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`
)

function createMemoryStorage() {
  const data = new Map()
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, String(value)) },
    removeItem: key => { data.delete(key) }
  }
}

test('resolveMqttEndpoint preserves valid defaults and call conventions', () => {
  assert.deepEqual(resolveMqttEndpoint(), {
    ok: true,
    scheme: 'mqtt',
    host: DEFAULT_MQTT_HOST,
    port: DEFAULT_MQTT_PORT,
    brokerUrl: DEFAULT_MQTT_BROKER_URL
  })
  assert.deepEqual(resolveMqttEndpoint({}), {
    ok: true,
    scheme: 'mqtt',
    host: '127.0.0.1',
    port: 3333,
    brokerUrl: 'mqtt://127.0.0.1:3333'
  })
  assert.deepEqual(resolveMqttEndpoint({ host: '192.168.1.50', port: 1885 }), {
    ok: true,
    scheme: 'mqtt',
    host: '192.168.1.50',
    port: 1885,
    brokerUrl: 'mqtt://192.168.1.50:1885'
  })
  assert.deepEqual(resolveMqttEndpoint({ host: 'robot-nuc.local' }), {
    ok: true,
    scheme: 'mqtt',
    host: 'robot-nuc.local',
    port: 3333,
    brokerUrl: 'mqtt://robot-nuc.local:3333'
  })
  assert.deepEqual(resolveMqttEndpoint({ brokerUrl: 'MQTT://10.0.0.8:1883' }), {
    ok: true,
    scheme: 'mqtt',
    host: '10.0.0.8',
    port: 1883,
    brokerUrl: 'mqtt://10.0.0.8:1883'
  })
  assert.deepEqual(resolveMqttEndpoint({ brokerUrl: 'mqtt://10.0.0.8', port: 1884 }), {
    ok: true,
    scheme: 'mqtt',
    host: '10.0.0.8',
    port: 1884,
    brokerUrl: 'mqtt://10.0.0.8:1884'
  })
  assert.deepEqual(resolveMqttEndpoint({ brokerUrl: 'mqtt://[::1]:3333' }), {
    ok: true,
    scheme: 'mqtt',
    host: '::1',
    port: 3333,
    brokerUrl: 'mqtt://[::1]:3333'
  })
  assert.equal(formatMqttBrokerUrl('::1', 3333), 'mqtt://[::1]:3333')
  assert.equal(parseMqttBrokerUrl('mqtt://[::ffff:192.0.2.1]:3333').host, '::ffff:192.0.2.1')
})

test('resolveMqttEndpoint rejects unsupported schemes, malformed hosts, and invalid ports without falling back to localhost', () => {
  const invalidCases = [
    { brokerUrl: '' },
    { brokerUrl: '   ' },
    { brokerUrl: '192.168.1.10:3333' },
    { brokerUrl: 'mqtts://192.168.1.10:8883' },
    { brokerUrl: 'ws://192.168.1.10:8083' },
    { brokerUrl: 'wss://192.168.1.10:8084' },
    { brokerUrl: 'http://192.168.1.10:3333' },
    { brokerUrl: 'tcp://192.168.1.10:3333' },
    { brokerUrl: 'mqtt://' },
    { brokerUrl: 'mqtt://:3333' },
    { brokerUrl: 'mqtt://192.168.1.10:' },
    { brokerUrl: 'mqtt://192.168.1.10:0' },
    { brokerUrl: 'mqtt://192.168.1.10:65536' },
    { brokerUrl: 'mqtt://192.168.1.10:abc' },
    { brokerUrl: 'mqtt://999.168.1.10:3333' },
    { brokerUrl: 'mqtt://192.168.1:3333' },
    { brokerUrl: 'mqtt://192.168.1.10:3333/path' },
    { brokerUrl: 'mqtt://user:pass@192.168.1.10:3333' },
    { brokerUrl: 'mqtt://bad host:3333' },
    { brokerUrl: 'mqtt://[192.0.2.1::]:3333' },
    { brokerUrl: 'mqtt://[192.0.2.1::1]:3333' },
    { brokerUrl: 'mqtt://127.0.0.1:3333', port: 0 },
    { brokerUrl: 'mqtt://127.0.0.1:3333', port: 70000 },
    { host: '' },
    { host: '   ' },
    { host: 'mqtt://192.168.1.10' },
    { host: '192.168.1.10:3333' },
    { host: '256.0.0.1', port: 3333 },
    { host: '192.168.1.10', port: 0 },
    { host: '192.168.1.10', port: -1 },
    { host: '192.168.1.10', port: 65536 },
    { host: '192.168.1.10', port: 3333.5 },
    { host: '192.168.1.10', port: Number.NaN },
    { port: 0 }
  ]

  for (const input of invalidCases) {
    const result = resolveMqttEndpoint(input)
    assert.equal(result.ok, false, `Expected invalid for ${JSON.stringify(input)}`)
    assert.ok(
      typeof result.error === 'string' && result.error.trim().length > 0,
      `Expected displayable error for ${JSON.stringify(input)}`
    )
  }

  // Unsupported TLS scheme explicitly tells user backend supports mqtt:// only
  const tlsResult = parseMqttBrokerUrl('mqtts://192.168.1.10:8883')
  assert.equal(tlsResult.ok, false)
  assert.match(tlsResult.error, /mqtts:\/\//)
  assert.match(tlsResult.error, /mqtt:\/\//)
})

test('settings keep invalid host and URL edits from emitting a connect request', async () => {
  setActivePinia(createPinia())
  useDashboardStore()
  const storage = createMemoryStorage()
  const ruleManager = createCompetitionRuleManager({ storage, persistLegacyKeys: false })
  const setupStore = createSetupConfigStore({ storage, ruleManager })
  const slot = ruleManager.activeRule.value.operatorRoleSlots.find(s => s.connectable)
  setupStore.updateRuleField('team', 'red')
  setupStore.updateRuleField('roleKey', slot.roleKey)

  const scope = effectScope()
  const events = []
  let exposed = null
  scope.run(() =>
    SetupWizardDialog.setup(
      {
        visible: true,
        initialStep: 'mqtt',
        setupStore,
        ruleManager,
        codecOptions: [],
        udpDecoderBackendLabel: '未启动',
        udpOutputResolutionLabel: '未就绪',
        udpRuntimePhase: 'idle',
        udpRuntimeLabel: '未启动',
        udpLastError: '',
        mqttActiveClientId: null
      },
      {
        emit: event => events.push(event),
        expose: value => {
          exposed = value
        }
      }
    )
  )

  try {
    setupStore.updateMqttHost('invalid host')
    await nextTick()
    assert.equal(setupStore.draft.common.mqtt.host, 'invalid host')
    assert.ok(exposed.mqttHostError.value)
    setupStore.updateMqttPort(1884)
    await nextTick()
    assert.equal(setupStore.draft.common.mqtt.host, 'invalid host')
    assert.equal(exposed.mqttEndpointValidation.value.ok, false)
    exposed.requestMqttConnection()
    assert.deepEqual(events, [])

    setupStore.updateMqttHost('192.168.1.50')
    await nextTick()
    setupStore.updateMqttBrokerUrl('invalid-broker-url')
    await nextTick()
    setupStore.updateMqttPort(1883)
    await nextTick()
    assert.equal(setupStore.draft.common.mqtt.brokerUrl, 'invalid-broker-url')
    assert.equal(exposed.mqttEndpointValidation.value.ok, false)
    exposed.requestMqttConnection()
    assert.deepEqual(events, [])

    setupStore.updateMqttBrokerUrl('mqtt://192.168.1.51')
    await nextTick()
    assert.equal(exposed.mqttEndpointValidation.value.brokerUrl, 'mqtt://192.168.1.51:1883')
    exposed.requestMqttConnection()
    assert.deepEqual(events, ['connect-mqtt'])
  } finally {
    scope.stop()
  }
})

test('session controller rejects invalid MQTT endpoints with displayable error and zero transport calls', async () => {
  const ruleManager = createCompetitionRuleManager({ storage: createMemoryStorage() })
  const slot = ruleManager.activeRule.value.operatorRoleSlots.find(s => s.connectable)
  ruleManager.selectOperatorPosition('red', slot.roleKey)
  const expectedClientId = ruleManager.activeOperatorPosition.value.clientId

  const connectCalls = []
  let getStatusCalls = 0
  let revision = 1
  const controller = createMqttSessionController({
    ruleManager,
    transport: {
      async connect(config) {
        connectCalls.push(config)
        revision += 1
        return true
      },
      async disconnect() {
        revision += 1
        return true
      },
      async getStatus() {
        getStatusCalls += 1
        return {
          status: 'connected',
          connected: true,
          clientId: expectedClientId,
          revision,
          sessionId: revision
        }
      }
    },
    startRule: async () => () => {}
  })

  try {
    for (const badInput of [
      { brokerUrl: 'http://192.168.1.2:3333', port: 3333 },
      { brokerUrl: 'mqtts://192.168.1.2:8883', port: 8883 },
      { brokerUrl: 'not-a-valid-url', port: 3333 },
      { brokerUrl: 'mqtt://192.168.1.2:99999', port: 99999 },
      { host: '', port: 3333 },
      { host: '999.0.0.1', port: 3333 },
      { host: '192.168.1.2', port: 0 }
    ]) {
      const res = await controller.connect(badInput)
      assert.equal(res.success, false)
      assert.equal(res.reason, 'invalid-endpoint')
      assert.ok(res.error && res.error.length > 0)
      assert.equal(controller.state.lastError, res.error)
      assert.equal(controller.state.connected, false)
    }

    assert.equal(connectCalls.length, 0, 'invalid endpoints must never invoke transport.connect')
    assert.equal(getStatusCalls, 0, 'invalid endpoints must never invoke transport.getStatus')

    // Valid default connect still works and clears lastError
    const okRes = await controller.connect({})
    assert.equal(okRes.success, true)
    assert.equal(okRes.reason, 'connected')
    assert.equal(controller.state.lastError, '')
    assert.equal(connectCalls.length, 1)
    assert.equal(connectCalls[0].host, '127.0.0.1')
    assert.equal(connectCalls[0].port, 3333)
  } finally {
    await controller.disconnect()
    controller.dispose()
  }
})

test('mqttAdapter.connect validates endpoint before invoking backend and makes zero invoke calls on invalid input', async () => {
  tauriInvokeCalls = []
  globalThis.__mqttEndpointTestInvokeCalls = tauriInvokeCalls
  try {
    await assert.rejects(
      () => mqttAdapter.connect({ brokerUrl: 'mqtts://192.168.1.10:8883' }),
      /mqtts:\/\//
    )
    await assert.rejects(
      () => mqttAdapter.connect({ host: '', port: 3333 }),
      /不能为空/
    )
    await assert.rejects(
      () => mqttAdapter.connect({ host: '192.168.1.10', port: 70000 }),
      /端口/
    )
    assert.equal(tauriInvokeCalls.length, 0)

    const ok = await mqttAdapter.connect({ brokerUrl: 'mqtt://192.168.1.10:1885', clientId: '3' })
    assert.equal(ok, true)
    assert.equal(tauriInvokeCalls.length, 1)
    assert.equal(tauriInvokeCalls[0].cmd, 'mqtt_connect')
    assert.equal(tauriInvokeCalls[0].args.config.host, '192.168.1.10')
    assert.equal(tauriInvokeCalls[0].args.config.port, 1885)
  } finally {
    delete globalThis.__mqttEndpointTestInvokeCalls
  }
})

test('all connection entry points share unified mqttEndpoint validation without localhost fallback', () => {
  for (const file of [
    'src/app/mqttSessionLifecycle.ts',
    'src/app/setupConfigStore.ts',
    'src/communication/mqtt/mqttAdapter.ts',
    'src/desktop/api.ts'
  ]) {
    assert.match(read(file), /mqttEndpoint/, file)
  }
  assert.doesNotMatch(read('src/ui/setup/SetupWizardDialog.vue'), /match\?\.\[2\]\s*\|\|\s*'127\.0\.0\.1'/)
  assert.doesNotMatch(read('src/app/mqttSessionLifecycle.ts'), /match\?\.\[1\]\s*\|\|\s*'127\.0\.0\.1'/)
})
