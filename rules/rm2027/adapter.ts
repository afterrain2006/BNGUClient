import type { ClientUpdate } from '@core/contracts/ClientUpdate'
import { adaptAdditionalTelemetry, globalMatchUpdate } from '@rules/rm2027/telemetry'
import type { RobotModuleAvailability } from '@core/models/robot/RobotState'
import type { Rm2027DecodedMessage } from '@rules/rm2027/decoder'
import type {
  Rm2027GlobalUnitStatus,
  Rm2027RobotDynamicStatus,
  Rm2027RobotModuleStatus,
  Rm2027RobotPosition,
  Rm2027RobotStaticStatus
} from '@rules/rm2027/types'

export function isValidRobotId(robotId: number | undefined): robotId is number {
  return robotId !== undefined && Number.isInteger(robotId) && robotId > 0
}

function toModuleAvailability(status: number | undefined): RobotModuleAvailability | undefined {
  if (status === undefined) return undefined
  // RM2027 section 2.2.12: 0=离线，1=在线，2=因安装不规范被视为离线
  if (status === 0 || status === 2) return 'offline'
  if (status === 1) return 'online'
  return 'unknown'
}

function toModular42mmAvailability(status: number | undefined): RobotModuleAvailability | undefined {
  if (status === undefined) return undefined
  // RM2027 section 2.2.12: 0=未拥有，1=拥有
  if (status === 0) return 'offline'
  if (status === 1) return 'online'
  return 'unknown'
}

export function adaptRm2027Message(
  message: Rm2027DecodedMessage,
  selfRobotId: number
): ClientUpdate[] {
  switch (message.messageType) {
    case 'GlobalUnitStatus': {
      const data = message.data as Rm2027GlobalUnitStatus
      const allyOffset = selfRobotId < 100 ? 0 : 100
      const enemyOffset = selfRobotId < 100 ? 100 : 0
      // RM2027 V1.0.0 section 2.2.4: allies 1,3,4,7, then enemies 1,3,4,7.
      const teamRobotIds = [1, 3, 4, 7]
      const robotIds = [
        ...teamRobotIds.map(id => id + allyOffset),
        ...teamRobotIds.map(id => id + enemyOffset)
      ]

      const updates: ClientUpdate[] = robotIds.flatMap((robotId, index) => {
        const currentHealth = data.robotHealth?.[index]
        return currentHealth === undefined ? [] : [{ robotId, combat: { currentHealth } }]
      })
      const match = globalMatchUpdate(message.data, selfRobotId)
      if (match) updates.push(match)
      return updates
    }

    case 'RobotPosition': {
      const data = message.data as Rm2027RobotPosition
      if (!isValidRobotId(data.robotId)) return []

      return [{
        robotId: data.robotId,
        pose: {
          position: { x: data.x, y: data.y, z: data.z },
          yaw: data.yaw
        }
      }]
    }

    case 'RobotStaticStatus': {
      const data = message.data as Rm2027RobotStaticStatus
      if (!isValidRobotId(data.robotId)) return []

      return [{
        robotId: data.robotId,
        operational: {
          connected: data.connectionState === 0
            ? false
            : data.connectionState === 1 ? true : undefined,
          onField: data.fieldState === 0
            ? true
            : data.fieldState === 1 ? false : undefined,
          lifeState: data.aliveState === 0
            ? 'unknown'
            : data.aliveState === 1
              ? 'alive'
              : data.aliveState === 2 ? 'destroyed' : undefined
        },
        configuration: {
          shooterPerformance: data.performanceSystemShooter === undefined
            ? undefined
            : (['unknown', 'cooling', 'burst'] as const)[data.performanceSystemShooter] ?? 'unknown',
          chassisPerformance: data.performanceSystemChassis === undefined
            ? undefined
            : (['unknown', 'health', 'power'] as const)[data.performanceSystemChassis] ?? 'unknown',
          level: data.level,
          maxHealth: data.maxHealth,
          maxHeat: data.maxHeat,
          heatCooldownRate: data.heatCooldownRate,
          maxPower: data.maxPower,
          maxBufferEnergy: data.maxBufferEnergy,
          maxChassisEnergy: data.maxChassisEnergy
        }
      }]
    }

    case 'RobotDynamicStatus': {
      const data = message.data as Rm2027RobotDynamicStatus

      // RM2027 section 2.2.11: field 4 is reserved; currentChassisEnergy is not transmitted here.
      return [{
        robotId: selfRobotId,
        combat: {
          currentHealth: data.currentHealth,
          currentHeat: data.currentHeat,
          lastProjectileFireRate: data.lastProjectileFireRate,
          currentBufferEnergy: data.currentBufferEnergy,
          currentExperience: data.currentExperience,
          experienceForUpgrade: data.experienceForUpgrade,
          totalProjectilesFired: data.totalProjectilesFired,
          remainingAmmo: data.remainingAmmo,
          isOutOfCombat: data.isOutOfCombat,
          outOfCombatCountdown: data.outOfCombatCountdown,
          canRemoteHeal: data.canRemoteHeal,
          canRemoteAmmo: data.canRemoteAmmo
        }
      }]
    }

    case 'RobotModuleStatus': {
      const data = message.data as Rm2027RobotModuleStatus
      const modular42mmRaw = data.modular_42mm ?? data.modular42mm

      return [{
        robotId: selfRobotId,
        modules: {
          powerManager: toModuleAvailability(data.powerManager),
          rfid: toModuleAvailability(data.rfid),
          lightStrip: toModuleAvailability(data.lightStrip),
          smallShooter: toModuleAvailability(data.smallShooter),
          bigShooter: toModuleAvailability(data.bigShooter),
          uwb: toModuleAvailability(data.uwb),
          armor: toModuleAvailability(data.armor),
          videoTransmission: toModuleAvailability(data.videoTransmission),
          capacitor: toModuleAvailability(data.capacitor),
          mainController: toModuleAvailability(data.mainController),
          modular42mm: toModular42mmAvailability(modular42mmRaw)
        }
      }]
    }

    default:
      return adaptAdditionalTelemetry(message.messageType, message.data, selfRobotId)
  }
}
