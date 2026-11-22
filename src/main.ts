import '@/assets/main.css'
import '@/assets/modals.css'


import { createApp, watch } from 'vue'
import App from '@/app/App.vue'
import pinia from '@/state'
import { addLog } from '@/state/ui/log'
import { mqttSessionController } from '@/app/rm2026RuleLifecycle'
import { mqttAdapter } from '@/communication/mqtt/mqttAdapter'
import { useRobotStore } from '@/state/telemetry/robotStore'
import { useMatchStore } from '@/state/telemetry/matchStore'
import { useCustomDataStore } from '@/state/telemetry/customDataStore'
import { useConnectionStore } from '@/state/telemetry/connectionStore'
import type { UnlistenFn } from '@tauri-apps/api/event'

let stopMqttStatus: UnlistenFn | undefined
let mqttRuleDisposed = false

const stopInvalidateSub = mqttSessionController.onInvalidateSessionData(() => {
  useRobotStore(pinia).clearSession()
  useMatchStore(pinia).reset()
  useCustomDataStore(pinia).clear()
  useConnectionStore(pinia).resetSession()
})

const stopTeamSub = mqttSessionController.onSessionTeamChange(team => {
  useConnectionStore(pinia).perspectiveTeam = team
})

const stopConnSub = mqttSessionController.onConnectionStateChange(snapshot => {
  const connectionStore = useConnectionStore(pinia)
  connectionStore.connected = snapshot.connected
  connectionStore.activeClientId = snapshot.connected ? snapshot.activeClientId : null
  if (!snapshot.connected) {
    connectionStore.perspectiveTeam = null
  }
})

import.meta.hot?.dispose(() => {
  mqttRuleDisposed = true
  stopMqttStatus?.()
  stopMqttStatus = undefined
  stopInvalidateSub()
  stopTeamSub()
  stopConnSub()
  mqttSessionController.dispose()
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
  app.mount('#app')
  observeRobotStateInDev()
  console.log(`[startup] vue mounted in ${(performance.now() - startupAt).toFixed(1)}ms`)

  try {
    const unlisten = await mqttAdapter.onStatus(status => {
      mqttSessionController.reconcileStatus(status)
    })
    if (mqttRuleDisposed) {
      unlisten()
    } else {
      stopMqttStatus = unlisten
      try {
        mqttSessionController.reconcileStatus(await mqttAdapter.getStatus())
      } catch (error) {
        console.warn('[startup] MQTT status snapshot unavailable', error)
      }
    }
  } catch (error) {
    console.warn('[startup] Competition Rule MQTT status listener unavailable', error)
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
