import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import type { RawMqttMessage } from '@core/contracts/RawMqttMessage'
import { resolveMqttEndpoint } from '@/communication/mqtt/mqttEndpoint'

export interface MqttStatus {
  status: string
  connected: boolean
  reconnectAttempt?: number
  clientId: string | null
  revision: number
  sessionId?: number
}

export interface MqttConnectionStamp {
  sessionId: number
  connectionRevision: number
}

export function getMqttConnectionStamp(status: MqttStatus): MqttConnectionStamp | null {
  if (typeof status.sessionId !== 'number' || !Number.isSafeInteger(status.sessionId) || status.sessionId <= 0) return null
  return { sessionId: status.sessionId, connectionRevision: status.revision }
}

export interface MqttPublishOptions {
  qos?: number
  retain?: boolean
}

type TauriRawMqttMessage = {
  topic: string
  payload: unknown
}

type TauriMqttMessageBatch = {
  sessionId: number
  revision: number
  messages: TauriRawMqttMessage[]
}

function normalizePayload(payload: unknown): Uint8Array {
  if (payload instanceof Uint8Array) {
    return payload
  }

  if (payload instanceof ArrayBuffer) {
    return new Uint8Array(payload)
  }

  if (ArrayBuffer.isView(payload)) {
    return new Uint8Array(
      payload.buffer,
      payload.byteOffset,
      payload.byteLength
    )
  }

  if (Array.isArray(payload)) {
    return Uint8Array.from(
      payload.map(value => Number(value) & 0xff)
    )
  }

  throw new Error(
    `Unsupported MQTT payload: ${Object.prototype.toString.call(payload)}`
  )
}

function normalizeMessage(
  message: TauriRawMqttMessage
): RawMqttMessage {
  return {
    topic: message.topic,
    payload: normalizePayload(message.payload)
  }
}

export const mqttAdapter = {
  async connect(config: Record<string, unknown>): Promise<boolean> {
    const endpoint = resolveMqttEndpoint({
      host: config.host as string | undefined,
      port: config.port as number | string | undefined,
      brokerUrl: config.brokerUrl as string | undefined
    })
    if (!endpoint.ok) {
      throw new Error(endpoint.error)
    }
    return await invoke<boolean>('mqtt_connect', {
      config: {
        ...config,
        host: endpoint.host,
        port: endpoint.port
      }
    })
  },

  async disconnect(): Promise<boolean> {
    return await invoke<boolean>('mqtt_disconnect')
  },

  async subscribe(topics: string[]): Promise<boolean> {
    return await invoke<boolean>('mqtt_subscribe', { topics })
  },

  async unsubscribe(topics: string[]): Promise<boolean> {
    return await invoke<boolean>('mqtt_unsubscribe', { topics })
  },

  async publishRaw(
    topic: string,
    payload: Uint8Array,
    connection: MqttConnectionStamp,
    options: MqttPublishOptions = {}
  ): Promise<boolean> {
    return await invoke<boolean>('mqtt_publish_raw', {
      data: {
        ...connection,
        topic,
        payload: Array.from(payload),
        qos: options.qos ?? 1,
        retain: options.retain ?? false
      }
    })
  },

  async getStatus(): Promise<MqttStatus> {
    return await invoke<MqttStatus>('mqtt_get_status')
  },

  async onStatus(
    handler: (status: MqttStatus) => void
  ): Promise<UnlistenFn> {
    return await listen<MqttStatus>(
      'mqtt-status',
      event => handler(event.payload)
    )
  },

  async onMessage(
    handler: (message: RawMqttMessage, connection: MqttConnectionStamp) => void
  ): Promise<UnlistenFn> {
    return await listen<TauriMqttMessageBatch>('mqtt-message-batch', ({ payload }) => {
      const connection = { sessionId: payload.sessionId, connectionRevision: payload.revision }
      for (const message of payload.messages) {
        handler(normalizeMessage(message), connection)
      }
    })
  }
}
