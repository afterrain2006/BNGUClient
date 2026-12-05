import { mergeOperatorInputs, type OperatorInput } from '@core/contracts/OperatorInput'
import type { OutboundMqttMessage } from '@core/contracts/OutboundMqttMessage'
import type { MqttControlRule } from '@core/rules/types'

// One active send and one coalesced pending input. Relative motion accumulates;
// key/button state is replaced. A release frame discards pending motion.
export function createControlSender(options: {
  rule: MqttControlRule
  publish(message: OutboundMqttMessage): Promise<boolean>
  onError(error: unknown): void
}) {
  let generation = 0
  let connection: string | null = null
  let disposed = false
  let sending: { publishing: boolean } | null = null
  let pendingRelease: OperatorInput | null = null
  let pending: OperatorInput | null = null

  async function dispatch(input: OperatorInput): Promise<void> {
    const session = generation
    const operation = { publishing: false }
    sending = operation
    try {
      const messages = await options.rule.encode(input)
      for (const message of messages) {
        if (session !== generation || disposed || connection === null) return
        operation.publishing = true
        if (!await options.publish(message)) throw new Error('MQTT control publish failed')
        operation.publishing = false
      }
    } catch (error) {
      if (session === generation && !disposed) options.onError(error)
    } finally {
      if (sending === operation) {
        sending = null
        const next = pendingRelease ?? pending
        if (pendingRelease) pendingRelease = null
        else pending = null
        if (next) void dispatch(next)
      }
    }
  }

  return {
    setConnection(identity: string | null): void {
      if (identity === connection) return
      connection = identity
      generation += 1
      pending = null
      pendingRelease = null
      sending = null
    },
    send(
      input: OperatorInput,
      sendOptions: { force?: boolean; cancelInFlight?: boolean } = {}
    ): void {
      if (disposed || connection === null) return
      if (sendOptions.cancelInFlight) {
        generation += 1
        pending = null
        // Encoding can be superseded, but an issued publish must finish before release.
        if (sending?.publishing) {
          pendingRelease = input
        } else {
          pendingRelease = null
          void dispatch(input)
        }
        return
      }
      if (sending) {
        pending = sendOptions.force || !pending ? input : mergeOperatorInputs(pending, input)
      } else {
        void dispatch(input)
      }
    },
    dispose(): void {
      disposed = true
      generation += 1
      pending = null
      pendingRelease = null
      sending = null
    }
  }
}
