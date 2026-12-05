import { mqttAdapter, type MqttConnectionStamp } from '@/communication/mqtt/mqttAdapter'
import type { OutboundMqttMessage } from '@core/contracts/OutboundMqttMessage'
import type { MqttControlRule } from '@core/rules/types'
import { createControlSender } from '@/communication/control/controlSender'
import { mqttSessionController } from '@/app/mqttSessionLifecycle'
import { competitionRuleManager } from '@/app/competitionRules'

export interface ClientControlOutputOptions {
  sessionController?: Pick<typeof mqttSessionController, 'state'>
  ruleManager?: Pick<typeof competitionRuleManager, 'state'>
  publishRaw?: typeof mqttAdapter.publishRaw
}

function sameConnectionStamp(
  a: MqttConnectionStamp | null,
  b: MqttConnectionStamp | null
): boolean {
  if (!a || !b) return false
  return a.sessionId === b.sessionId && a.connectionRevision === b.connectionRevision
}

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
export function createClientControlOutput(
  rule: MqttControlRule = createActiveCompetitionControlRule(),
  options: ClientControlOutputOptions = {}
) {
  const sessionController = options.sessionController ?? mqttSessionController
  const ruleManager = options.ruleManager ?? competitionRuleManager
  const publishRaw = options.publishRaw ?? mqttAdapter.publishRaw
  const messageContext = new WeakMap<
    OutboundMqttMessage,
    { stamp: MqttConnectionStamp; epoch: number }
  >()
  let lastErrorAt = 0

  const getValidConnectionStamp = (): MqttConnectionStamp | null => {
    const state = sessionController.state
    if (!state.connected || state.teardownInProgress || !state.activeClientId) {
      return null
    }
    return state.connectionStamp
  }

  const guardedRule: MqttControlRule = {
    inputPolicy: rule.inputPolicy,
    async encode(input) {
      const stampBefore = getValidConnectionStamp()
      if (!stampBefore) {
        return []
      }
      const epochBefore = ruleManager.state.sessionEpoch
      const messages = await rule.encode(input)
      const stampAfter = getValidConnectionStamp()
      if (
        !stampAfter ||
        ruleManager.state.sessionEpoch !== epochBefore ||
        !sameConnectionStamp(stampBefore, stampAfter)
      ) {
        return []
      }
      for (const message of messages) {
        messageContext.set(message, { stamp: stampAfter, epoch: epochBefore })
      }
      return messages
    }
  }

  const sender = createControlSender({
    rule: guardedRule,
    publish: message => {
      const expected = messageContext.get(message)
      const connection = getValidConnectionStamp()
      if (
        !expected ||
        !connection ||
        ruleManager.state.sessionEpoch !== expected.epoch ||
        !sameConnectionStamp(connection, expected.stamp)
      ) {
        return Promise.resolve(false)
      }
      return publishRaw(message.topic, message.payload, connection, message)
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
