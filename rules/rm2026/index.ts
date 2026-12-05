import type { MqttRule } from '@core/rules/types'
import { adaptRm2026Message, isValidRobotId } from '@rules/rm2026/adapter'
import { decodeRm2026Message } from '@rules/rm2026/decoder'
import type { Rm2026RobotStaticStatus } from '@rules/rm2026/types'
import type { Team } from '@core/models/match/MatchState'
import { createRm2026ConfigSchema } from '@rules/rm2026/configSchema'
export { DEFAULT_MQTT_CONFIG } from './defaults'
export { encodeRm2026Command } from '@rules/rm2026/commands'
export { createRm2026ControlRule } from '@rules/rm2026/control'

export const RULE_ID = 'rm2026' as const
export const RULE_LABEL = 'RMUC 2026' as const

export interface Rm2026OperatorRoleSlot {
  roleKey: string
  roleLabel: string
  robotType: string
  redRobotId: number | null
  blueRobotId: number | null
  connectable: boolean
  pendingVerification?: boolean
  pendingReason?: string
}

export interface Rm2026ViewableRobotEntry {
  name: string
  id: number
  type: string
  team: Team
  roleLabel: string
}

export const RM2026_OPERATOR_ROLE_SLOTS: readonly Rm2026OperatorRoleSlot[] = [
  {
    roleKey: 'hero-1',
    roleLabel: '1 号英雄',
    robotType: 'hero',
    redRobotId: 1,
    blueRobotId: 101,
    connectable: true
  },
  {
    roleKey: 'engineer-2',
    roleLabel: '2 号工程',
    robotType: 'engineer',
    redRobotId: 2,
    blueRobotId: 102,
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
    roleKey: 'aerial-6',
    roleLabel: '6 号无人机',
    robotType: 'aerial',
    redRobotId: 6,
    blueRobotId: 106,
    connectable: true
  }
] as const

export const RM2026_VIEWABLE_ROBOTS: readonly Rm2026ViewableRobotEntry[] = [
  { name: '红方1号英雄', id: 1, type: 'hero', team: 'red', roleLabel: '1 号英雄' },
  { name: '红方2号工程', id: 2, type: 'engineer', team: 'red', roleLabel: '2 号工程' },
  { name: '红方3号步兵', id: 3, type: 'infantry', team: 'red', roleLabel: '3 号步兵' },
  { name: '红方4号步兵', id: 4, type: 'infantry', team: 'red', roleLabel: '4 号步兵' },
  { name: '红方6号无人机', id: 6, type: 'aerial', team: 'red', roleLabel: '6 号无人机' },
  { name: '红方7号哨兵', id: 7, type: 'sentry', team: 'red', roleLabel: '7 号哨兵' },
  { name: '蓝方1号英雄', id: 101, type: 'hero', team: 'blue', roleLabel: '1 号英雄' },
  { name: '蓝方2号工程', id: 102, type: 'engineer', team: 'blue', roleLabel: '2 号工程' },
  { name: '蓝方3号步兵', id: 103, type: 'infantry', team: 'blue', roleLabel: '3 号步兵' },
  { name: '蓝方4号步兵', id: 104, type: 'infantry', team: 'blue', roleLabel: '4 号步兵' },
  { name: '蓝方6号无人机', id: 106, type: 'aerial', team: 'blue', roleLabel: '6 号无人机' },
  { name: '蓝方7号哨兵', id: 107, type: 'sentry', team: 'blue', roleLabel: '7 号哨兵' }
] as const

const RM2026_ENABLED_COMMANDS = new Set<string>([
  'KeyboardMouseControl',
  'CustomControl',
  'CommonCommand',
  'HeroDeployModeEventCommand',
  'RuneActivateCommand',
  'DartCommand',
  'SentryCtrlCommand',
  'AirSupportCommand',
  'RobotPerformanceSelectionCommand',
  'AssemblyCommand',
  'MapClickInfoNotify'
])

export function isRm2026CommandEnabled(messageType: string): boolean {
  return RM2026_ENABLED_COMMANDS.has(messageType)
}

export interface Rm2026RuleOptions {
  selfRobotId: number
}

function isSupportedSelfRobotId(robotId: number): boolean {
  return Number.isInteger(robotId) && (
    (robotId >= 1 && robotId <= 11) ||
    (robotId >= 101 && robotId <= 111)
  )
}

export function parseRm2026ClientId(clientId: string): number | null {
  if (!/^(?:[1-9]|1[01]|10[1-9]|11[01])$/.test(clientId)) return null
  const robotId = Number(clientId)
  return isSupportedSelfRobotId(robotId) ? robotId : null
}

// Protocol numbering is interpreted here; the client session only consumes identity.
export function parseRm2026Identity(clientId: string): { robotId: number; team: Team } | null {
  const robotId = parseRm2026ClientId(clientId)
  return robotId === null ? null : { robotId, team: robotId < 100 ? 'red' : 'blue' }
}

export const RM2026_CONFIG_SCHEMA = createRm2026ConfigSchema({
  ruleId: RULE_ID,
  ruleLabel: RULE_LABEL,
  operatorRoleSlots: RM2026_OPERATOR_ROLE_SLOTS,
  viewableRobots: RM2026_VIEWABLE_ROBOTS,
  parseClientId: parseRm2026ClientId
})

// One Rule instance is bound to one established MQTT connection identity.
export function createRm2026Rule(options: Rm2026RuleOptions): MqttRule {
  if (!isSupportedSelfRobotId(options.selfRobotId)) {
    throw new RangeError(`Invalid RM2026 selfRobotId: ${options.selfRobotId}`)
  }

  const selfRobotId = options.selfRobotId
  let warnedMismatchedStaticRobotId: number | undefined

  return {
    handle(message) {
      const decoded = decodeRm2026Message(message.topic, message.payload)
      if (!decoded) return []

      if (decoded.messageType === 'RobotStaticStatus') {
        const messageRobotId = (decoded.data as Rm2026RobotStaticStatus).robotId
        if (!isValidRobotId(messageRobotId) || messageRobotId !== selfRobotId) {
          if (warnedMismatchedStaticRobotId !== messageRobotId) {
            warnedMismatchedStaticRobotId = messageRobotId
            console.warn(`[RM2026 Rule] RobotStaticStatus robotId ${String(messageRobotId)} does not match active client robotId ${selfRobotId}; update ignored`)
          }
          return []
        }
        warnedMismatchedStaticRobotId = undefined
      }

      return adaptRm2026Message(decoded, selfRobotId)
    },

    reset() {
      warnedMismatchedStaticRobotId = undefined
    }
  }
}
