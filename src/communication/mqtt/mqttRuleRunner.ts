import type { UnlistenFn } from '@tauri-apps/api/event'
import { mqttAdapter, type MqttConnectionStamp } from '@/communication/mqtt/mqttAdapter'
import type { MqttRule } from '@core/rules/types'
import { useRobotStore } from '@/state/telemetry/robotStore'
import { useMatchStore } from '@/state/telemetry/matchStore'
import { useConnectionStore } from '@/state/telemetry/connectionStore'
import { useCustomDataStore } from '@/state/telemetry/customDataStore'
import { createCustomDataInput } from '@/communication/custom-data/customDataInput'

export async function startMqttRule(
  rule: MqttRule,
  connection: MqttConnectionStamp | null = null
): Promise<UnlistenFn> {
  const robotStore = useRobotStore()
  const matchStore = useMatchStore()
  const connectionStore = useConnectionStore()
  const customDataStore = useCustomDataStore()
  const customInput = createCustomDataInput({
    loadConfig: () => window.api.getRobotConfig(),
    parse: (path, bytes) => window.api.parseCustomData(path, bytes),
    apply: customDataStore.set
  })
  let acceptingMessages = true

  const unlistenStatus = await mqttAdapter.onStatus(status => {
    if (connection && (status.sessionId !== connection.sessionId || status.revision < connection.connectionRevision)) return
    acceptingMessages = Boolean(status.connected) && connectionStore.connected !== false
    if (!status.connected) {
      rule.reset()
      customInput.reset()
    }
  })

  try {
    const unlistenMessage = await mqttAdapter.onMessage((message, source) => {
      if (!acceptingMessages || connectionStore.connected === false) return
      if (connection && (source?.sessionId !== connection.sessionId ||
        source.connectionRevision !== connection.connectionRevision)) return
      connectionStore.recordMessage()

      try {
        for (const update of rule.handle(message)) {
          if (!('scope' in update)) robotStore.applyUpdate(update)
          else if (update.scope === 'match') matchStore.applyUpdate(update)
          else customInput.handle(update)
        }
      } catch (error) {
        console.error('[MQTT Rule Runner] failed to process message', error)
      }
    })

    return () => {
      acceptingMessages = false
      customInput.dispose()
      unlistenMessage()
      unlistenStatus()
      rule.reset()
    }
  } catch (error) {
    customInput.dispose()
    unlistenStatus()
    rule.reset()
    throw error
  }
}
