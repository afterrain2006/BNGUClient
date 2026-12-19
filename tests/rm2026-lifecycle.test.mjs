import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import protobuf from 'protobufjs/light.js'

const proto = JSON.parse(readFileSync(new URL('../rules/rm2026/generated/mqtt-proto.json', import.meta.url), 'utf8'))
const root = protobuf.Root.fromJSON(proto)
const bundle = await build({
  stdin: {
    contents: `
      export {
        createRm2026RuleLifecycle,
        createMqttSessionController,
        bindMqttSessionRuntime
      } from '../src/app/mqttSessionLifecycle'
      export { createCompetitionRuleManager } from '../src/app/competitionRules'
      export { createPinia, setActivePinia } from 'pinia'
      export { useConnectionStore } from '../src/state/telemetry/connectionStore'
      export { useDashboardStore } from '../src/state/ui/dashboard'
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
  createRm2026RuleLifecycle,
  createMqttSessionController,
  bindMqttSessionRuntime,
  createCompetitionRuleManager,
  createPinia,
  setActivePinia,
  useConnectionStore,
  useDashboardStore
} = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`
)

const dynamicType = root.lookupType('RobotDynamicStatus')
const dynamicMessage = {
  topic: 'RobotDynamicStatus',
  payload: dynamicType.encode(dynamicType.fromObject({ currentHealth: 42 })).finish()
}
const status = (revision, connected, clientId = null) => ({
  revision, connected, clientId, status: connected ? 'connected' : 'disconnected'
})

test('RM2026 lifecycle replaces and stops Rule listeners only when active identity changes', async () => {
  const rules = []
  const stops = []
  let invalidations = 0
  const lifecycle = createRm2026RuleLifecycle(async rule => {
    rules.push(rule)
    const index = rules.length - 1
    return () => stops.push(index)
  }, () => { invalidations += 1 })

  lifecycle.reconcile(status(1, true, '3'))
  await Promise.resolve()
  assert.equal(rules.length, 1)
  assert.equal(invalidations, 1)
  assert.equal(rules[0].handle(dynamicMessage)[0].robotId, 3)

  lifecycle.reconcile(status(2, true, '3'))
  lifecycle.reconcile(status(1, true, '4')) // stale snapshot must not undo a newer event
  assert.equal(rules.length, 1)
  assert.equal(invalidations, 1)
  assert.deepEqual(stops, [])

  lifecycle.reconcile(status(3, true, '4'))
  await Promise.resolve()
  assert.deepEqual(stops, [0])
  assert.equal(invalidations, 2)
  assert.equal(rules.length, 2)
  assert.deepEqual(rules[0].handle(dynamicMessage), [])
  assert.equal(rules[1].handle(dynamicMessage)[0].robotId, 4)

  lifecycle.reconcile(status(4, false))
  assert.deepEqual(stops, [0, 1])
  assert.equal(invalidations, 3)
  assert.deepEqual(rules[1].handle(dynamicMessage), [])
  lifecycle.dispose()
  assert.equal(invalidations, 4)
})

test('RM2026 lifecycle closes a pending listener after dispose', async () => {
  let resolveStart
  let stopCount = 0
  const lifecycle = createRm2026RuleLifecycle(() => new Promise(resolve => {
    resolveStart = resolve
  }), () => {})
  lifecycle.reconcile(status(1, true, '3'))
  lifecycle.dispose()
  resolveStart(() => { stopCount += 1 })
  await Promise.resolve()
  assert.equal(stopCount, 1)
  lifecycle.reconcile(status(2, true, '4'))
  assert.equal(stopCount, 1)
})

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function createMemoryStorage() {
  const data = new Map()
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, String(value)) },
    removeItem: key => { data.delete(key) }
  }
}

test('a new connection revision replaces the old listener even if a disconnect event was lost', async () => {
  for (const ruleId of ['rm2026', 'rm2027']) {
    const manager = createCompetitionRuleManager({ storage: createMemoryStorage() })
    manager.selectCompetitionRule(ruleId)
    manager.selectOperatorPosition('red', 'infantry-3')
    const stamps = []
    let stopped = 0
    const controller = createMqttSessionController({
      ruleManager: manager,
      transport: {
        async connect() { return true },
        async getStatus() { return { ...status(10, true, '3'), sessionId: 5 } },
        async disconnect() { return true }
      },
      async startRule(_, stamp) { stamps.push(stamp); return () => { stopped++ } }
    })
    try {
      assert.equal((await controller.connect()).success, true)
      assert.equal(controller.armControl(), true)
      controller.reconcileStatus({ ...status(12, true, '3'), sessionId: 5 })
      assert.equal(controller.state.controlArmed, false)
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(stamps.map(s => s.connectionRevision), [10, 12])
      assert.equal(stopped, 1)
      assert.equal(controller.state.sessionReady, true)
    } finally { controller.dispose() }
  }
})

test('rule listener failure separates MQTT transport from listener readiness, recovers on retry, and unbinds late old registrations', async () => {
  setActivePinia(createPinia())
  const connectionStore = useConnectionStore()
  const dashboardStore = useDashboardStore()
  const ruleManager = createCompetitionRuleManager({ storage: createMemoryStorage() })
  ruleManager.selectCompetitionRule('rm2026')
  ruleManager.selectOperatorPosition('red', 'infantry-3')

  let backendRevision = 10
  let backendSessionId = 1
  const registrationAttempts = []
  let startRuleHandler = null

  const controller = createMqttSessionController({
    ruleManager,
    transport: {
      async connect() {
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
          clientId: '3',
          revision: backendRevision,
          sessionId: backendSessionId
        }
      }
    },
    startRule: (rule, connection) => startRuleHandler(rule, connection)
  })

  const runtime = bindMqttSessionRuntime({
    controller,
    onStatus: async () => () => {},
    getStatus: async () => ({
      status: 'disconnected',
      connected: false,
      clientId: null,
      revision: 0
    }),
    stores: {
      clearSessionData() {
        connectionStore.resetSession()
        dashboardStore.clearMqttMessages()
      },
      setPerspectiveTeam(team) {
        connectionStore.perspectiveTeam = team
      },
      applyConnectionSnapshot(snapshot) {
        dashboardStore.mqttStatus = snapshot.status
        connectionStore.connected = snapshot.connected
        connectionStore.activeClientId = snapshot.connected ? snapshot.activeClientId : null
        connectionStore.ruleListenerStatus = snapshot.ruleListenerStatus
        connectionStore.ruleListenerError = snapshot.ruleListenerError
        if (!snapshot.connected) {
          connectionStore.perspectiveTeam = null
        }
      }
    }
  })

  try {
    // 1. Inject registration failure: MQTT transport connects, but rule listener fails
    startRuleHandler = async (rule, connection) => {
      registrationAttempts.push({ rule, connection, mode: 'fail' })
      throw new Error('IPC listener permission denied')
    }
    const connectRes = await controller.connect({ host: '127.0.0.1', port: 3333 })
    await new Promise(r => setImmediate(r))

    assert.equal(connectRes.success, true)
    assert.equal(controller.state.status, 'connected')
    assert.equal(controller.state.connected, true)
    assert.equal(controller.state.ruleListenerStatus, 'error')
    assert.equal(controller.state.ruleListenerError, 'IPC listener permission denied')
    assert.equal(controller.state.sessionReady, false)
    assert.equal(connectionStore.connected, true)
    assert.equal(connectionStore.ruleListenerStatus, 'error')
    assert.equal(connectionStore.ruleListenerError, 'IPC listener permission denied')
    assert.equal(connectionStore.sessionReady, false)
    assert.equal(controller.armControl(), false, 'transport alone must not enable control')

    // 2. Retry #1 hangs (delayed registration), then Retry #2 succeeds immediately
    const hangingAttempt = deferred()
    let hangingUnlistenCalls = 0
    let activeUnlistenCalls = 0

    startRuleHandler = (rule, connection) => {
      registrationAttempts.push({ rule, connection, mode: 'hanging' })
      return hangingAttempt.promise
    }
    const firstRetryPromise = controller.retryRuleListener()
    assert.equal(controller.armControl(), false, 'registration is still pending')
    assert.equal(controller.state.ruleListenerStatus, 'registering')
    assert.equal(controller.state.sessionReady, false)
    assert.equal(connectionStore.connected, true)
    assert.equal(connectionStore.ruleListenerStatus, 'registering')

    startRuleHandler = async (rule, connection) => {
      registrationAttempts.push({ rule, connection, mode: 'success' })
      return () => { activeUnlistenCalls += 1 }
    }
    const secondRetryOk = await controller.retryRuleListener()
    assert.equal(secondRetryOk, true)
    assert.equal(controller.state.connected, true)
    assert.equal(controller.state.ruleListenerStatus, 'ready')
    assert.equal(controller.state.ruleListenerError, '')
    assert.equal(controller.state.sessionReady, true)
    assert.equal(connectionStore.connected, true)
    assert.equal(connectionStore.activeClientId, '3')
    assert.equal(connectionStore.perspectiveTeam, 'red')
    assert.equal(connectionStore.ruleListenerStatus, 'ready')
    assert.equal(connectionStore.sessionReady, true)

    // 3. Old hanging registration resolves late -> must immediately unbind and NOT clobber active ready listener
    hangingAttempt.resolve(() => { hangingUnlistenCalls += 1 })
    const firstRetryOk = await firstRetryPromise
    assert.equal(firstRetryOk, false)
    assert.equal(hangingUnlistenCalls, 1, 'late old registration must be immediately unbound')
    assert.equal(activeUnlistenCalls, 0, 'active listener must remain bound')
    assert.equal(controller.state.ruleListenerStatus, 'ready')
    assert.equal(controller.state.sessionReady, true)

    // Old registration rule handle rejects stale messages, while active rule handles normally
    const hangingRule = registrationAttempts[1].rule
    const activeRule = registrationAttempts[2].rule
    assert.deepEqual(hangingRule.handle(dynamicMessage), [])
    assert.equal(activeRule.handle(dynamicMessage)[0].robotId, 3)

    // 4. Late rejection from another superseded attempt must NOT overwrite ready state
    const failingOldAttempt = deferred()
    assert.equal(controller.armControl(), true)
    startRuleHandler = (rule, connection) => {
      registrationAttempts.push({ rule, connection, mode: 'late-reject' })
      return failingOldAttempt.promise
    }
    const supersededPromise = controller.retryRuleListener()
    assert.equal(controller.state.controlArmed, false, 'listener replacement must release control')
    startRuleHandler = async (rule, connection) => {
      registrationAttempts.push({ rule, connection, mode: 'success-2' })
      return () => {}
    }
    assert.equal(await controller.retryRuleListener(), true)
    assert.equal(controller.state.ruleListenerStatus, 'ready')
    failingOldAttempt.reject(new Error('stale rejection'))
    assert.equal(await supersededPromise, false)
    assert.equal(controller.state.controlArmed, false, 'a retry cannot rearm control')
    assert.equal(controller.state.ruleListenerStatus, 'ready')
    assert.equal(controller.state.ruleListenerError, '')
  } finally {
    runtime.dispose()
    await controller.disconnect()
    controller.dispose()
  }
})

test('bindMqttSessionRuntime unbinds delayed backend onStatus registration on dispose and Cockpit.vue has no duplicate session subscriptions', async () => {
  setActivePinia(createPinia())
  const connectionStore = useConnectionStore()
  const ruleManager = createCompetitionRuleManager({ storage: createMemoryStorage() })
  const controller = createMqttSessionController({
    ruleManager,
    startRule: async () => () => {}
  })

  const statusListenGate = deferred()
  let unlistenCalls = 0
  let getStatusCalls = 0
  let emittedHandler = null

  const runtime = bindMqttSessionRuntime({
    controller,
    onStatus: handler => {
      emittedHandler = handler
      return statusListenGate.promise
    },
    getStatus: async () => {
      getStatusCalls += 1
      return { status: 'connected', connected: true, clientId: '3', revision: 5, sessionId: 5 }
    },
    stores: {
      clearSessionData: () => connectionStore.resetSession(),
      setPerspectiveTeam: team => { connectionStore.perspectiveTeam = team },
      applyConnectionSnapshot: snap => {
        connectionStore.connected = snap.connected
        connectionStore.ruleListenerStatus = snap.ruleListenerStatus
      }
    }
  })

  // Unmount / dispose BEFORE delayed onStatus resolves
  runtime.dispose()
  statusListenGate.resolve(() => { unlistenCalls += 1 })
  await runtime.ready

  assert.equal(unlistenCalls, 1, 'delayed onStatus registration must unbind immediately after dispose')
  assert.equal(getStatusCalls, 0, 'disposed runtime must not fetch initial snapshot')

  // Even if backend somehow fires callback after dispose, it must not reconcile
  emittedHandler?.({ status: 'connected', connected: true, clientId: '3', revision: 99, sessionId: 99 })
  assert.equal(controller.state.connected, false)
  controller.dispose()

  // Verify Cockpit.vue no longer duplicates main.ts session/status subscriptions
  const cockpitSource = readFileSync(new URL('../src/pages/Cockpit.vue', import.meta.url), 'utf8')
  const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
  assert.match(mainSource, /bindMqttSessionRuntime/)
  assert.doesNotMatch(cockpitSource, /mqttSessionController\.onConnectionStateChange/)
  assert.doesNotMatch(cockpitSource, /mqttSessionController\.onInvalidateSessionData/)
  assert.doesNotMatch(cockpitSource, /window\.api\?\.mqtt\?\.onStatus/)
  assert.doesNotMatch(cockpitSource, /window\.api\?\.mqtt\?\.getStatus/)
})

test('desktop api deferred event listener unbinds immediately if unmounted before Tauri listen resolves', async () => {
  const apiBundle = await build({
    entryPoints: [fileURLToPath(new URL('../src/desktop/api.ts', import.meta.url))],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    tsconfig: fileURLToPath(new URL('../tsconfig.json', import.meta.url)),
    plugins: [
      {
        name: 'mock-tauri-deferred-listen',
        setup(buildObj) {
          buildObj.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({
            path: 'mock-core',
            namespace: 'mock'
          }))
          buildObj.onLoad({ filter: /^mock-core$/, namespace: 'mock' }, () => ({
            contents: `
              export class Channel {}
              export async function invoke() { return true }
            `,
            loader: 'js'
          }))
          buildObj.onResolve({ filter: /^@tauri-apps\/api\/event$/ }, () => ({
            path: 'mock-event',
            namespace: 'mock'
          }))
          buildObj.onLoad({ filter: /^mock-event$/, namespace: 'mock' }, () => ({
            contents: `
              export function listen(name, handler) {
                return globalThis.__deferredListenMock(name, handler)
              }
            `,
            loader: 'js'
          }))
        }
      }
    ]
  })

  const listenGate = deferred()
  let rawUnlistenCalls = 0
  let deliveredEvents = 0
  let capturedHandler = null

  globalThis.window = {}
  globalThis.__deferredListenMock = (_name, handler) => {
    capturedHandler = handler
    return listenGate.promise
  }

  try {
    await import(
      `data:text/javascript;base64,${Buffer.from(apiBundle.outputFiles[0].contents).toString('base64')}`
    )
    const cleanup = globalThis.window.api.mqtt.onStatus(() => {
      deliveredEvents += 1
    })
    // Unmount BEFORE Tauri listen() resolves
    cleanup()
    listenGate.resolve(() => { rawUnlistenCalls += 1 })
    await new Promise(r => setImmediate(r))

    assert.equal(rawUnlistenCalls, 1, 'delayed Tauri listen must be unbound immediately after cleanup')
    capturedHandler?.({ payload: { status: 'connected', connected: true, revision: 1 } })
    assert.equal(deliveredEvents, 0, 'disposed listener must ignore late events')
  } finally {
    delete globalThis.__deferredListenMock
    delete globalThis.window
  }
})
