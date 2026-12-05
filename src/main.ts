import '@/assets/main.css'
import '@/assets/modals.css'


import { createApp, watch } from 'vue'
import App from '@/app/App.vue'
import pinia, { useDashboardStore } from '@/state'
import { addLog } from '@/state/ui/log'
import {
  bindMqttSessionRuntime,
  mqttSessionController
} from '@/app/mqttSessionLifecycle'
import { mqttAdapter } from '@/communication/mqtt/mqttAdapter'
import { useRobotStore } from '@/state/telemetry/robotStore'
import { useMatchStore } from '@/state/telemetry/matchStore'
import { useCustomDataStore } from '@/state/telemetry/customDataStore'
import { useConnectionStore } from '@/state/telemetry/connectionStore'

let sessionRuntime: ReturnType<typeof bindMqttSessionRuntime> | null = null
let mqttRuntimeDisposed = false

function ensureSessionRuntimeBound(): ReturnType<typeof bindMqttSessionRuntime> {
  if (sessionRuntime) return sessionRuntime
  sessionRuntime = bindMqttSessionRuntime({
    controller: mqttSessionController,
    onStatus: handler => mqttAdapter.onStatus(handler),
    getStatus: () => mqttAdapter.getStatus(),
    disposeControllerOnDispose: true,
    stores: {
      clearSessionData() {
        useRobotStore(pinia).clearSession()
        useMatchStore(pinia).reset()
        useCustomDataStore(pinia).clear()
        useConnectionStore(pinia).resetSession()
        useDashboardStore(pinia).clearMqttMessages()
      },
      setPerspectiveTeam(team) {
        useConnectionStore(pinia).perspectiveTeam = team
      },
      applyConnectionSnapshot(snapshot) {
        const connectionStore = useConnectionStore(pinia)
        const dashboardStore = useDashboardStore(pinia)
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
  return sessionRuntime
}

import.meta.hot?.dispose(() => {
  mqttRuntimeDisposed = true
  sessionRuntime?.dispose()
  sessionRuntime = null
})

function observeRobotStateInDev(): void {
  if (!import.meta.env.DEV) return

  const robotStore = useRobotStore()
  let timer: ReturnType<typeof setTimeout> | undefined
  let latest: Array<{
    robotId: number
    level?: number
    position: { x?: number; y?: number; z?: number }
    yaw?: number
    currentHealth?: number
  }> = []

  const stop = watch(
    () => Object.values(robotStore.robots).map(robot => ({
      robotId: robot.identity.robotId,
      level: robot.configuration.level,
      position: { ...robot.pose.position },
      yaw: robot.pose.yaw,
      currentHealth: robot.combat.currentHealth
    })),
    snapshot => {
      latest = snapshot
      if (timer !== undefined) return
      timer = setTimeout(() => {
        timer = undefined
        console.debug('[RobotState DEV]', latest)
      }, 1000)
    }
  )

  import.meta.hot?.dispose(() => {
    stop()
    if (timer !== undefined) clearTimeout(timer)
  })
}

// --- 新增: 覆盖 console 函数 ---
const originalLog = console.log
console.log = (...args: unknown[]) => {
  addLog('log', ...args)
  originalLog.apply(console, args)
}

const originalWarn = console.warn
console.warn = (...args: unknown[]) => {
  addLog('warn', ...args)
  originalWarn.apply(console, args)
}

const originalError = console.error
console.error = (...args: unknown[]) => {
  addLog('error', ...args)
  originalError.apply(console, args)
}
// --- 结束 ---

// 创建 Vue 应用并注册 Pinia
async function bootstrap(): Promise<void> {
  const startupAt = performance.now()
  const desktopApiAt = performance.now()
  await import('@/desktop/api')
  console.log(`[startup] desktop API loaded in ${(performance.now() - desktopApiAt).toFixed(1)}ms`)

  const app = createApp(App)
  app.use(pinia)
  const runtime = !mqttRuntimeDisposed ? ensureSessionRuntimeBound() : null
  app.mount('#app')
  observeRobotStateInDev()
  console.log(`[startup] vue mounted in ${(performance.now() - startupAt).toFixed(1)}ms`)

  if (runtime) {
    await runtime.ready
  }

  // Signal the Rust side to reveal the window now that the UI is mounted,
  // eliminating the initial white flash.
  try {
    const { emit } = await import('@tauri-apps/api/event')
    await emit('frontend-ready')
    console.log(`[startup] frontend-ready emitted in ${(performance.now() - startupAt).toFixed(1)}ms`)
  } catch {
    // Non-Tauri environment (e.g., plain `vite` dev) — safe to ignore.
  }
}

void bootstrap()
