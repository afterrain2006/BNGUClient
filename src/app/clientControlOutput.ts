import { mqttAdapter } from '@/communication/mqtt/mqttAdapter'
import type { MqttControlRule } from '@core/rules/types'
import { createControlSender } from '@/communication/control/controlSender'
import { mqttSessionController } from '@/app/rm2026RuleLifecycle'
import { competitionRuleManager } from '@/app/competitionRules'

export function createActiveCompetitionControlRule(
  manager: Pick<typeof competitionRuleManager, 'activeRule' | 'state'> = competitionRuleManager
): MqttControlRule {
  const initialControlRule = manager.activeRule.value.createControlRule()
  return {
    inputPolicy: initialControlRule.inputPolicy,
    async encode(input) {
      const epochBeforeEncode = manager.state.sessionEpoch
      const activeControlRule = manager.activeRule.value.createControlRule()
      const messages = await activeControlRule.encode(input)
      // Drop in-flight control frames if rule or operator position switched during encoding.
      if (manager.state.sessionEpoch !== epochBeforeEncode) {
        return []
      }
      return messages
    }
  }
}

// The composition point for switching the control protocol; UI stays unchanged.
export function createClientControlOutput(rule: MqttControlRule = createActiveCompetitionControlRule()) {
  let lastErrorAt = 0
  const sender = createControlSender({
    rule,
    publish: message => {
      const connection = mqttSessionController.state.connectionStamp
      return connection
        ? mqttAdapter.publishRaw(message.topic, message.payload, connection, message)
        : Promise.resolve(false)
    },
    onError(error) {
      const now = Date.now()
      if (now - lastErrorAt < 1000) return
      lastErrorAt = now
      console.warn('[ControlOutput] 键鼠输入发送失败:', error)
    }
  })
  return { rule, sender }
}
