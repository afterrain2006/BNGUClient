import type { MqttRule } from '@core/rules/types'
import { adaptRm2027Message, isValidRobotId } from '@rules/rm2027/adapter'
import { decodeRm2027Message } from '@rules/rm2027/decoder'
import type { Rm2027RobotStaticStatus } from '@rules/rm2027/types'
import type { Team } from '@core/models/match/MatchState'
import { createRm2027ConfigSchema } from '@rules/rm2027/configSchema'
export { DEFAULT_MQTT_CONFIG } from './defaults'
export {
  encodeRm2027Command,
  isRm2027CommandEnabled,
  RM2027_ENABLED_COMMANDS,
  RM2027_REMOVED_COMMANDS,
  RM2027_UNVERIFIED_COMMANDS
} from '@rules/rm2027/commands'
export { createRm2027ControlRule } from '@rules/rm2027/control'

export const RULE_ID = 'rm2027' as const
export const RULE_LABEL = 'RMUC 2027' as const

export interface Rm2027OperatorRoleSlot {
  roleKey: string
  roleLabel: string
  robotType: string
  redRobotId: number | null
  blueRobotId: number | null
  connectable: boolean
  pendingVerification?: boolean
  pendingReason?: string
}

export interface Rm2027ViewableRobotEntry {
  name: string
  id: number
  type: string
  team: Team
  roleLabel: string
}

export const RM2027_OPERATOR_ROLE_SLOTS: readonly Rm2027OperatorRoleSlot[] = [
  {
    roleKey: 'heavy-1',
    roleLabel: '1 号重装',
    robotType: 'heavy',
    redRobotId: 1,
    blueRobotId: 101,
    connectable: true
  },
  {
    roleKey: 'infantry-3',
    roleLabel: '3 号步兵',
    robotType: 'infantry',
    redRobotId: 3,
    blueRobotId: 103,
    connectable: true
  },
  {
    roleKey: 'infantry-4',
    roleLabel: '4 号步兵',
    robotType: 'infantry',
    redRobotId: 4,
    blueRobotId: 104,
    connectable: true
  },
  {
    roleKey: 'commander-pending',
    roleLabel: '指挥手（待验证）',
    robotType: 'commander',
    redRobotId: null,
    blueRobotId: null,
    connectable: false,
    pendingVerification: true,
    pendingReason: '2027 指挥手的连接身份与操作权限待实机验证，暂不提供可连接选项'
  }
] as const

export const RM2027_VIEWABLE_ROBOTS: readonly Rm2027ViewableRobotEntry[] = [
  { name: '红方1号重装', id: 1, type: 'heavy', team: 'red', roleLabel: '1 号重装' },
  { name: '红方3号步兵', id: 3, type: 'infantry', team: 'red', roleLabel: '3 号步兵' },
  { name: '红方4号步兵', id: 4, type: 'infantry', team: 'red', roleLabel: '4 号步兵' },
  { name: '红方7号哨兵', id: 7, type: 'sentry', team: 'red', roleLabel: '7 号哨兵' },
  { name: '蓝方1号重装', id: 101, type: 'heavy', team: 'blue', roleLabel: '1 号重装' },
  { name: '蓝方3号步兵', id: 103, type: 'infantry', team: 'blue', roleLabel: '3 号步兵' },
  { name: '蓝方4号步兵', id: 104, type: 'infantry', team: 'blue', roleLabel: '4 号步兵' },
  { name: '蓝方7号哨兵', id: 107, type: 'sentry', team: 'blue', roleLabel: '7 号哨兵' }
] as const

export interface Rm2027RuleOptions {
  selfRobotId: number
}

const SUPPORTED_RM2027_OPERATOR_IDS = new Set<number>([1, 3, 4, 101, 103, 104])

function isSupportedSelfRobotId(robotId: number): boolean {
  return Number.isInteger(robotId) && SUPPORTED_RM2027_OPERATOR_IDS.has(robotId)
}

export function parseRm2027ClientId(clientId: string): number | null {
  if (!/^(?:1|3|4|101|103|104)$/.test(clientId)) return null
  const robotId = Number(clientId)
  return isSupportedSelfRobotId(robotId) ? robotId : null
}

// Protocol numbering is interpreted here; the client session only consumes identity.
export function parseRm2027Identity(clientId: string): { robotId: number; team: Team } | null {
  const robotId = parseRm2027ClientId(clientId)
  return robotId === null ? null : { robotId, team: robotId < 100 ? 'red' : 'blue' }
}

export const RM2027_CONFIG_SCHEMA = createRm2027ConfigSchema({
  ruleId: RULE_ID,
  ruleLabel: RULE_LABEL,
  operatorRoleSlots: RM2027_OPERATOR_ROLE_SLOTS,
  viewableRobots: RM2027_VIEWABLE_ROBOTS,
  parseClientId: parseRm2027ClientId
})

// One Rule instance is bound to one established MQTT connection identity.
export function createRm2027Rule(options: Rm2027RuleOptions): MqttRule {
  if (!isSupportedSelfRobotId(options.selfRobotId)) {
    throw new RangeError(`Invalid RM2027 selfRobotId: ${options.selfRobotId}`)
  }

  const selfRobotId = options.selfRobotId
  let warnedMismatchedStaticRobotId: number | undefined

  return {
    handle(message) {
      const decoded = decodeRm2027Message(message.topic, message.payload)
      if (!decoded) return []

      if (decoded.messageType === 'RobotStaticStatus') {
        const messageRobotId = (decoded.data as Rm2027RobotStaticStatus).robotId
        if (!isValidRobotId(messageRobotId) || messageRobotId !== selfRobotId) {
          if (warnedMismatchedStaticRobotId !== messageRobotId) {
            warnedMismatchedStaticRobotId = messageRobotId
            console.warn(`[RM2027 Rule] RobotStaticStatus robotId ${String(messageRobotId)} does not match active client robotId ${selfRobotId}; update ignored`)
          }
          return []
        }
        warnedMismatchedStaticRobotId = undefined
      }

      return adaptRm2027Message(decoded, selfRobotId)
    },

    reset() {
      warnedMismatchedStaticRobotId = undefined
    }
  }
}
