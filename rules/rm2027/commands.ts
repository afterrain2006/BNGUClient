import { getProtoRoot } from '@rules/rm2027/decoder'

export const RM2027_ENABLED_COMMANDS = new Set<string>([
  'KeyboardMouseControl',
  'CustomControl',
  'RobotPerformanceSelectionCommand'
])

export const RM2027_REMOVED_COMMANDS = new Set<string>([
  'HeroDeployModeEventCommand',
  'AirSupportCommand',
  'MapClickInfoNotify'
])

export const RM2027_UNVERIFIED_COMMANDS = new Set<string>([
  'CommonCommand',
  'AssemblyCommand',
  'RuneActivateCommand',
  'DartCommand',
  'SentryCtrlCommand',
  'MapClickCmd'
])

export function isRm2027CommandEnabled(messageType: string): boolean {
  return RM2027_ENABLED_COMMANDS.has(messageType)
}

function readRecordNumber(record: Record<string, unknown>, camelKey: string, snakeKey: string): number {
  const value = record[camelKey] ?? record[snakeKey] ?? 0

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Invalid KeyboardMouseControl payload: ${camelKey} must be a finite number`)
  }

  return Math.trunc(value)
}

function readRecordBool(record: Record<string, unknown>, camelKey: string, snakeKey: string): boolean {
  const value = record[camelKey] ?? record[snakeKey] ?? false

  if (typeof value !== 'boolean') {
    throw new Error(`Invalid KeyboardMouseControl payload: ${camelKey} must be a boolean`)
  }

  return value
}

function writeVarint32(bytes: number[], value: number): void {
  let unsignedValue = value >>> 0

  while (unsignedValue > 0x7f) {
    bytes.push((unsignedValue & 0x7f) | 0x80)
    unsignedValue >>>= 7
  }

  bytes.push(unsignedValue)
}

function writeInt32Varint(bytes: number[], value: number): void {
  if (value >= 0) {
    writeVarint32(bytes, value)
    return
  }

  let unsignedValue = BigInt.asUintN(64, BigInt(value))

  while (unsignedValue > 0x7fn) {
    bytes.push(Number((unsignedValue & 0x7fn) | 0x80n))
    unsignedValue >>= 7n
  }

  bytes.push(Number(unsignedValue))
}

function writeBoolVarint(bytes: number[], value: boolean): void {
  bytes.push(value ? 1 : 0)
}

function encodeKeyboardMouseControlPayload(payload: unknown): Uint8Array {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid KeyboardMouseControl payload: payload must be an object')
  }

  const record = payload as Record<string, unknown>
  const mouseX = readRecordNumber(record, 'mouseX', 'mouse_x')
  const mouseY = readRecordNumber(record, 'mouseY', 'mouse_y')
  const mouseZ = readRecordNumber(record, 'mouseZ', 'mouse_z')
  const keyboardValue = readRecordNumber(record, 'keyboardValue', 'keyboard_value')
  const leftButtonDown = readRecordBool(record, 'leftButtonDown', 'left_button_down')
  const rightButtonDown = readRecordBool(record, 'rightButtonDown', 'right_button_down')
  const midButtonDown = readRecordBool(record, 'midButtonDown', 'mid_button_down')

  if (
    mouseX < -0x80000000 ||
    mouseX > 0x7fffffff ||
    mouseY < -0x80000000 ||
    mouseY > 0x7fffffff ||
    mouseZ < -0x80000000 ||
    mouseZ > 0x7fffffff
  ) {
    throw new Error('Invalid KeyboardMouseControl payload: mouse fields must fit int32')
  }

  if (keyboardValue < 0 || keyboardValue > 0xffffffff) {
    throw new Error('Invalid KeyboardMouseControl payload: keyboardValue must fit uint32')
  }

  const bytes: number[] = []

  bytes.push(0x08)
  writeInt32Varint(bytes, mouseX)
  bytes.push(0x10)
  writeInt32Varint(bytes, mouseY)
  bytes.push(0x18)
  writeInt32Varint(bytes, mouseZ)
  bytes.push(0x20)
  writeBoolVarint(bytes, leftButtonDown)
  bytes.push(0x28)
  writeBoolVarint(bytes, rightButtonDown)
  bytes.push(0x30)
  writeVarint32(bytes, keyboardValue)
  bytes.push(0x38)
  writeBoolVarint(bytes, midButtonDown)

  return new Uint8Array(bytes)
}

function validateRm2027PerformanceSelection(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid RobotPerformanceSelectionCommand payload: payload must be an object')
  }
  const record = payload as Record<string, unknown>
  const shooter = Number(record.shooter ?? 0)
  const chassis = Number(record.chassis ?? 0)
  const rawSentryControl = record.sentryControl ?? record.sentry_control
  if (shooter !== 1 && shooter !== 2) {
    throw new Error(
      `Invalid RM2027 RobotPerformanceSelectionCommand shooter value: ${String(record.shooter)} (RM2027 supports 1=cooling, 2=burst)`
    )
  }
  if (chassis !== 1 && chassis !== 2) {
    throw new Error(
      `Invalid RM2027 RobotPerformanceSelectionCommand chassis value: ${String(record.chassis)} (RM2027 supports 1=health, 2=power)`
    )
  }
  if (rawSentryControl !== undefined && rawSentryControl !== 0) {
    throw new Error('RM2027 RobotPerformanceSelectionCommand sentry_control is pending verification and disabled')
  }
  return {
    shooter,
    chassis,
    ...(rawSentryControl === 0 ? { sentryControl: 0 } : {})
  }
}

export async function encodeRm2027Command(messageType: string, payload: unknown): Promise<Uint8Array> {
  if (RM2027_REMOVED_COMMANDS.has(messageType)) {
    throw new Error(`Command ${messageType} is not supported in RMUC 2027 protocol`)
  }

  if (RM2027_UNVERIFIED_COMMANDS.has(messageType) || !isRm2027CommandEnabled(messageType)) {
    throw new Error(`Command ${messageType} is pending verification and disabled in RMUC 2027`)
  }

  if (messageType === 'KeyboardMouseControl') {
    return encodeKeyboardMouseControlPayload(payload)
  }

  let normalizedPayload = payload as Record<string, unknown>
  if (messageType === 'RobotPerformanceSelectionCommand') {
    normalizedPayload = validateRm2027PerformanceSelection(payload)
  }

  const root = getProtoRoot()
  const MessageType = root.lookupType(messageType)
  const errMsg = MessageType.verify(normalizedPayload)

  if (errMsg) {
    throw new Error(`Invalid ${messageType} payload: ${errMsg}`)
  }

  const message = MessageType.fromObject(normalizedPayload)
  return MessageType.encode(message).finish()
}
