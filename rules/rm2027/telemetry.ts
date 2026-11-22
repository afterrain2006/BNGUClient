import type { ClientUpdate, MatchUpdate } from '@core/contracts/ClientUpdate'
import type {
  BaseState,
  MatchEndReason,
  MatchStage,
  MatchWinner,
  SpecialMechanismKind,
  Team,
  ZoneControlState
} from '@core/models/match/MatchState'
import type { BuffKind, PenaltyKind } from '@core/models/robot/RobotEffects'

type Data = Record<string, unknown>

const stages: MatchStage[] = ['not-started', 'preparation', 'self-check', 'countdown', 'fighting', 'settlement']
const bases: BaseState[] = ['invincible', 'armor-closed', 'armor-open']
const winners: MatchWinner[] = ['draw', 'red', 'blue']
const endReasons: MatchEndReason[] = [
  'unknown',
  'base-destroyed',
  'control-degree',
  'total-damage',
  'remaining-health',
  'draw',
  'aborted',
  'referee'
]
const buffs: BuffKind[] = ['unknown', 'attack', 'defense', 'cooling', 'power', 'healing', 'ammo', 'terrain']
const penalties: PenaltyKind[] = ['unknown', 'yellow-card', 'both-yellow-cards', 'red-card', 'over-power', 'over-heat', 'over-fire-rate']
const events = [
  'unknown',
  'kill',
  'outpost-destroyed',
  'rune-arms',
  'rune-activated',
  'red-outpost-zone-control-changed',
  'blue-outpost-zone-control-changed',
  'red-base-zone-control-changed',
  'blue-base-zone-control-changed',
  'dart-hit',
  'dart-gate-open',
  'base-attacked',
  'outpost-stopped',
  'base-armor-open',
  'assembly-forced-exit',
  'assembly-result',
  'modular-42mm-installed'
]
const postures = ['unknown', 'attack', 'defense', 'move'] as const
const shooterPerformances = ['unknown', 'cooling', 'burst'] as const
const chassisPerformances = ['unknown', 'health', 'power'] as const
const dartGateStates = ['closed', 'opening', 'open'] as const

function number(data: Data, ...keys: string[]): number | undefined {
  for (const key of keys) {
    if (typeof data[key] === 'number') return data[key]
  }
  return undefined
}

function bool(data: Data, ...keys: string[]): boolean | undefined {
  for (const key of keys) {
    if (typeof data[key] === 'boolean') return data[key]
  }
  return undefined
}

function numbers(data: Data, ...keys: string[]): number[] | undefined {
  for (const key of keys) {
    if (Array.isArray(data[key])) return data[key].map(Number)
  }
  return undefined
}

function numericFields<K extends string>(data: Data, keys: readonly K[]): Partial<Record<K, number>> {
  return Object.fromEntries(keys.map(key => [key, number(data, key)])) as Partial<Record<K, number>>
}

function enumValue<T extends string>(data: Data, key: string, values: readonly T[]): T | 'unknown' | undefined {
  const value = number(data, key)
  return value === undefined ? undefined : values[value] ?? 'unknown'
}

/**
 * RM2027 Section 2.2.4:
 * - base_shield (field 3): 己方基地阵地控制状态（1=被己方完全控制，2=被对方临时控制）
 * - enemy_base_shield (field 8): 对方基地阵地控制状态（1=被对方完全控制，2=被己方临时控制）
 */
function toBaseZoneControl(
  status: number | undefined,
  ownerTeam: Team,
  opponentTeam: Team
): ZoneControlState | undefined {
  if (status === undefined) return undefined
  if (status === 1) return `${ownerTeam}-full`
  if (status === 2) return `${opponentTeam}-temporary`
  return 'unknown'
}

/**
 * RM2027 Section 2.2.4:
 * - outpost_R_status (field 5): R 前哨站对应的前哨阵地控制状态
 * - outpost_B_status (field 10): B 前哨站对应的前哨阵地控制状态
 * 枚举值始终按当前接收方视角（己方 ally / 对方 enemy）编码：
 * 1=被己方完全控制，2=被己方临时控制，3=被对方临时控制，4=被对方完全控制
 */
function toOutpostZoneControl(
  status: number | undefined,
  ally: Team,
  enemy: Team
): ZoneControlState | undefined {
  if (status === undefined) return undefined
  if (status === 1) return `${ally}-full`
  if (status === 2) return `${ally}-temporary`
  if (status === 3) return `${enemy}-temporary`
  if (status === 4) return `${enemy}-full`
  return 'unknown'
}

function toSpecialMechanismKind(id: number, ally: Team, enemy: Team): SpecialMechanismKind {
  switch (id) {
    case 1:
      return `${ally}-fortress-occupied`
    case 2:
      return `${enemy}-fortress-occupied`
    case 3:
      return 'red-outpost-zone-activating'
    case 4:
      return 'blue-outpost-zone-activating'
    case 5:
      return 'red-base-zone-activating'
    case 6:
      return 'blue-base-zone-activating'
    default:
      return 'unknown'
  }
}

export function globalMatchUpdate(data: Data, selfRobotId: number): MatchUpdate | undefined {
  const ally: Team = selfRobotId < 100 ? 'red' : 'blue'
  const enemy: Team = ally === 'red' ? 'blue' : 'red'

  const baseHealth = number(data, 'baseHealth', 'base_health')
  const baseStatus = enumValue(data, 'baseStatus', bases) ?? enumValue(data, 'base_status', bases)
  const baseZoneControl = toBaseZoneControl(
    number(data, 'baseShield', 'base_shield'),
    ally,
    enemy
  )

  const enemyBaseHealth = number(data, 'enemyBaseHealth', 'enemy_base_health')
  const enemyBaseStatus = enumValue(data, 'enemyBaseStatus', bases) ?? enumValue(data, 'enemy_base_status', bases)
  const enemyBaseZoneControl = toBaseZoneControl(
    number(data, 'enemyBaseShield', 'enemy_base_shield'),
    enemy,
    ally
  )

  // Field 4 & 5 are always Red (R) outpost; Field 9 & 10 are always Blue (B) outpost.
  const redOutpostHealth = number(data, 'outpost_RHealth', 'outpostRHealth', 'outpost_R_health')
  const redOutpostZoneControl = toOutpostZoneControl(
    number(data, 'outpost_RStatus', 'outpostRStatus', 'outpost_R_status'),
    ally,
    enemy
  )
  const blueOutpostHealth = number(data, 'outpost_BHealth', 'outpostBHealth', 'outpost_B_health')
  const blueOutpostZoneControl = toOutpostZoneControl(
    number(data, 'outpost_BStatus', 'outpostBStatus', 'outpost_B_status'),
    ally,
    enemy
  )

  const projectileAllowances = numbers(data, 'robotBullets', 'robot_bullets')
  const totalDamageAlly = number(data, 'totalDamageAlly', 'total_damage_ally')
  const totalDamageEnemy = number(data, 'totalDamageEnemy', 'total_damage_enemy')
  const controlDegreeAlly = number(data, 'total_CPAlly', 'totalCPAlly', 'total_CP_ally')
  const controlDegreeEnemy = number(data, 'total_CPEnemy', 'totalCPEnemy', 'total_CP_enemy')

  const hasAnyMatchField = [
    baseHealth,
    baseStatus,
    baseZoneControl,
    enemyBaseHealth,
    enemyBaseStatus,
    enemyBaseZoneControl,
    redOutpostHealth,
    redOutpostZoneControl,
    blueOutpostHealth,
    blueOutpostZoneControl,
    projectileAllowances,
    totalDamageAlly,
    totalDamageEnemy,
    controlDegreeAlly,
    controlDegreeEnemy
  ].some(value => value !== undefined)

  if (!hasAnyMatchField) return undefined

  const allyTeamPatch = {
    baseHealth,
    baseState: baseStatus,
    baseZoneControl,
    outpostHealth: ally === 'red' ? redOutpostHealth : blueOutpostHealth,
    outpostZoneControl: ally === 'red' ? redOutpostZoneControl : blueOutpostZoneControl,
    totalDamage: totalDamageAlly,
    controlDegree: controlDegreeAlly,
    projectileAllowances
  }

  const enemyTeamPatch = {
    baseHealth: enemyBaseHealth,
    baseState: enemyBaseStatus,
    baseZoneControl: enemyBaseZoneControl,
    outpostHealth: enemy === 'red' ? redOutpostHealth : blueOutpostHealth,
    outpostZoneControl: enemy === 'red' ? redOutpostZoneControl : blueOutpostZoneControl,
    totalDamage: totalDamageEnemy,
    controlDegree: controlDegreeEnemy
  }

  return {
    scope: 'match',
    teams: {
      [ally]: allyTeamPatch,
      [enemy]: enemyTeamPatch
    }
  }
}

export function adaptAdditionalTelemetry(type: string, data: Data, selfRobotId: number): ClientUpdate[] {
  const ally: Team = selfRobotId < 100 ? 'red' : 'blue'
  const enemy: Team = ally === 'red' ? 'blue' : 'red'

  switch (type) {
    case 'GameStatus':
      return [{
        scope: 'match',
        status: {
          ...numericFields(data, ['currentRound', 'totalRounds', 'redScore', 'blueScore']),
          stage: enumValue(data, 'currentStage', stages),
          countdownSeconds: number(data, 'stageCountdownSec'),
          elapsedSeconds: number(data, 'stageElapsedSec'),
          paused: bool(data, 'isPaused'),
          winner: enumValue(data, 'gameResult', winners) ?? enumValue(data, 'winner', winners),
          endReason: enumValue(data, 'endReason', endReasons) ?? enumValue(data, 'reason', endReasons)
        }
      }]

    case 'GlobalLogisticsStatus':
      return [{
        scope: 'match',
        teams: {
          [ally]: {
            ...numericFields(data, ['remainingEconomy', 'techLevel', 'encryptionLevel']),
            totalEconomyObtained: data.totalEconomyObtained === undefined ? undefined : String(data.totalEconomyObtained)
          }
        }
      }]

    case 'GlobalSpecialMechanism': {
      const ids = numbers(data, 'mechanismId') ?? []
      const times = numbers(data, 'mechanismTimeSec') ?? []
      return [{
        scope: 'match',
        mechanisms: ids.map((id, index) => ({
          kind: toSpecialMechanismKind(id, ally, enemy),
          remainingSeconds: times[index] ?? 0
        }))
      }]
    }

    case 'Event':
      return [{
        scope: 'match',
        event: {
          kind: events[number(data, 'eventId') ?? 0] ?? 'unknown',
          parameters: String(data.param ?? '')
        }
      }]

    case 'RobotInjuryStat':
      return [{
        robotId: selfRobotId,
        injury: numericFields(data, [
          'totalDamage',
          'collisionDamage',
          'smallProjectileDamage',
          'largeProjectileDamage',
          'dartSplashDamage',
          'moduleOfflineDamage',
          'offlineDamage',
          'penaltyDamage',
          'serverKillDamage',
          'killerId'
        ])
      }]

    case 'RobotRespawnStatus':
      return [{
        robotId: selfRobotId,
        respawn: {
          ...numericFields(data, ['totalRespawnProgress', 'currentRespawnProgress', 'goldCostForRespawn']),
          isPendingRespawn: bool(data, 'isPendingRespawn'),
          canFreeRespawn: bool(data, 'canFreeRespawn'),
          canPayForRespawn: bool(data, 'canPayForRespawn')
        }
      }]

    case 'Buff': {
      const robotId = number(data, 'robotId')
      if (robotId === undefined || !Number.isInteger(robotId) || robotId <= 0) return []
      return [{
        robotId,
        buff: {
          kind: buffs[number(data, 'buffType') ?? 0] ?? 'unknown',
          level: number(data, 'buffLevel') ?? 0,
          durationSeconds: number(data, 'buffMaxTime') ?? 0,
          remainingSeconds: number(data, 'buffLeftTime') ?? 0
        }
      }]
    }

    case 'PenaltyInfo':
      return [{
        robotId: selfRobotId,
        penalty: {
          kind: penalties[number(data, 'penaltyType') ?? 0] ?? 'unknown',
          remainingSeconds: number(data, 'penaltyEffectSec') ?? 0,
          totalCount: number(data, 'totalPenaltyNum') ?? 0
        }
      }]

    case 'RadarInfoToClient': {
      // RM2027 Section 2.2.19: enemies 1,3,4,7, then allies 1,3,4,7. Coordinates are cm.
      const ids = [1, 3, 4, 7]
      const robotIds = [
        ...ids.map(id => id + (enemy === 'blue' ? 100 : 0)),
        ...ids.map(id => id + (ally === 'blue' ? 100 : 0))
      ]
      const entries = (Array.isArray(data.RadarSingleRobotInfo) ? data.RadarSingleRobotInfo : []) as Data[]
      const radar = entries.slice(0, robotIds.length).map((entry, index) => ({
        robotId: robotIds[index],
        x: number(entry, 'targetPosX') === undefined ? undefined : Number(entry.targetPosX) / 100,
        y: number(entry, 'targetPosY') === undefined ? undefined : Number(entry.targetPosY) / 100,
        highlighted: entry.isHighLight === undefined ? undefined : Number(entry.isHighLight) > 0,
        positioningOffline: entry.isHighLight === 2
      }))
      return [
        { scope: 'match', radar },
        ...radar
          .filter(entry => !entry.positioningOffline)
          .map(entry => ({
            robotId: entry.robotId,
            pose: { position: { x: entry.x, y: entry.y } }
          }))
      ]
    }

    case 'CustomByteBlock':
      return [{ scope: 'custom', robotId: selfRobotId, bytes: Uint8Array.from(numbers(data, 'data') ?? []) }]

    case 'RuneStatusSync':
      return [{
        scope: 'match',
        rune: {
          state: enumValue(data, 'runeStatus', ['unknown', 'inactive', 'activating', 'active'] as const),
          ...numericFields(data, ['activatedArms', 'averageRings'])
        }
      }]

    case 'SentryStatusSync':
      return [{
        robotId: selfRobotId,
        systems: {
          sentry: {
            posture: enumValue(data, 'postureId', postures),
            weakened: bool(data, 'isWeakened'),
            powered: bool(data, 'isPowered', 'is_powered')
          }
        }
      }]

    case 'TechCoreMotionStateSync':
      return [{
        robotId: selfRobotId,
        systems: {
          engineering: numericFields(data, [
            'maximumDifficultyLevel',
            'basicState',
            'putinState',
            'moveState',
            'rotateState',
            'enemyCoreStatus',
            'remainTimeAll',
            'remainTimeStep'
          ])
        }
      }]

    case 'RobotPerformanceSelectionSync':
      return [{
        robotId: selfRobotId,
        configuration: {
          shooterPerformance: enumValue(data, 'shooter', shooterPerformances),
          chassisPerformance: enumValue(data, 'chassis', chassisPerformances),
          sentryControl: number(data, 'sentryControl')
        }
      }]

    case 'DartSelectTargetStatusSync': {
      const openVal = number(data, 'open')
      return [{
        robotId: selfRobotId,
        systems: {
          dart: {
            target: enumValue(data, 'targetId', ['unknown', 'outpost', 'base-fixed', 'base-random-fixed', 'base-random-moving', 'base-end-moving'] as const),
            gateOpen: openVal === undefined ? undefined : openVal === 2,
            gateState: openVal === undefined ? undefined : dartGateStates[openVal] ?? 'unknown'
          }
        }
      }]
    }

    case 'SentryCtrlResult':
      return [{
        robotId: selfRobotId,
        systems: {
          controlResult: numericFields(data, ['commandId', 'resultCode'])
        }
      }]

    case 'RobotPathPlanInfo': {
      const senderId = number(data, 'senderId')
      if (senderId === undefined || senderId <= 0) return []
      const x = number(data, 'startPosX') ?? 0
      const y = number(data, 'startPosY') ?? 0
      const offsetX = numbers(data, 'offsetX') ?? []
      const offsetY = numbers(data, 'offsetY') ?? []
      return [{
        robotId: senderId,
        systems: {
          path: {
            intention: enumValue(data, 'intention', postures),
            points: [
              { x: x / 10, y: y / 10 },
              ...offsetX.map((dx, index) => ({
                x: (x + dx) / 10,
                y: (y + (offsetY[index] ?? 0)) / 10
              }))
            ]
          }
        }
      }]
    }

    default:
      return []
  }
}
