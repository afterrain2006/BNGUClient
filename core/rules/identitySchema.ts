import type { Team } from '@core/models/match/MatchState'
import {
  createRuleConfigSchema,
  type RuleConfigFieldDefinition,
  type RuleConfigFieldOption,
  type RuleConfigGroupDefinition,
  type RuleConfigSchema
} from '@core/rules/configSchema'

export interface RuleOperatorRoleSlotLike {
  roleKey: string
  roleLabel: string
  robotType: string
  redRobotId: number | null
  blueRobotId: number | null
  connectable: boolean
  pendingVerification?: boolean
  pendingReason?: string
}

export interface RuleViewableRobotLike {
  name: string
  id: number
  type: string
  team: Team
  roleLabel: string
}

export function deriveOperatorIdentityFromSlots(
  team: unknown,
  roleKey: unknown,
  slots: readonly RuleOperatorRoleSlotLike[],
  parseClientId: (clientId: string) => number | null
): {
  team: Team
  roleKey: string
  roleLabel: string
  robotType: string
  robotId: number
  clientId: string
  displayLabel: string
} | null {
  if (team !== 'red' && team !== 'blue') return null
  if (typeof roleKey !== 'string' || !roleKey) return null
  const slot = slots.find(item => item.roleKey === roleKey)
  if (!slot || !slot.connectable) return null
  const robotId = team === 'red' ? slot.redRobotId : slot.blueRobotId
  if (robotId === null) return null
  const clientId = String(robotId)
  if (parseClientId(clientId) !== robotId) return null
  return {
    team,
    roleKey: slot.roleKey,
    roleLabel: slot.roleLabel,
    robotType: slot.robotType,
    robotId,
    clientId,
    displayLabel: `${team === 'red' ? '红方' : '蓝方'} ${slot.roleLabel}`
  }
}

export function createCompetitionRuleConfigSchema(options: {
  ruleId: string
  ruleLabel: string
  version?: number
  operatorRoleSlots: readonly RuleOperatorRoleSlotLike[]
  viewableRobots: readonly RuleViewableRobotLike[]
  parseClientId: (clientId: string) => number | null
  extraGroups?: readonly RuleConfigGroupDefinition[]
  extraFields?: readonly RuleConfigFieldDefinition[]
}): RuleConfigSchema {
  const {
    ruleId,
    ruleLabel,
    version = 1,
    operatorRoleSlots,
    viewableRobots,
    parseClientId,
    extraGroups = [],
    extraFields = []
  } = options

  const baseGroups: RuleConfigGroupDefinition[] = [
    {
      id: 'operator-identity',
      title: '操控位置与机器人身份',
      description: `按 ${ruleLabel} 官方规则选择阵营与岗位，系统自动校验并派生只读 Client ID。`,
      section: 'wizard',
      wizardStep: 'identity'
    },
    {
      id: 'view-robot',
      title: '查看机器人（独立于操控身份）',
      description: '仅决定驾驶舱默认查看哪台机器人的遥测状态，不改变实际操控对象。',
      section: 'wizard',
      wizardStep: 'identity'
    }
  ]

  const baseFields: RuleConfigFieldDefinition[] = [
    {
      key: 'team',
      label: '所属阵营',
      description: '先选择红方或蓝方，岗位列表会按当前阵营显示对应的官方机器人 ID。',
      kind: 'radio',
      group: 'operator-identity',
      section: 'wizard',
      wizardStep: 'identity',
      required: true,
      defaultValue: 'red',
      options: [
        { value: 'red', label: '红方 (Red)', badge: '1-11' },
        { value: 'blue', label: '蓝方 (Blue)', badge: '101-111' }
      ],
      validate(value) {
        if (value === 'red' || value === 'blue') return { ok: true }
        return { ok: false, message: '请选择红方或蓝方阵营' }
      }
    },
    {
      key: 'roleKey',
      label: `操控岗位（${ruleLabel}）`,
      description: '待实机验证或规则不支持的岗位不可用于连接。',
      kind: 'radio',
      group: 'operator-identity',
      section: 'wizard',
      wizardStep: 'identity',
      required: true,
      defaultValue: '',
      dependsOn: [
        {
          field: 'team',
          reason: '请先选择所属阵营（红方或蓝方）',
          isSatisfied: values => values.team === 'red' || values.team === 'blue'
        }
      ],
      options(values): readonly RuleConfigFieldOption[] {
        const team: Team = values.team === 'blue' ? 'blue' : 'red'
        return operatorRoleSlots.map(slot => {
          const robotId = team === 'red' ? slot.redRobotId : slot.blueRobotId
          return {
            value: slot.roleKey,
            label: slot.roleLabel,
            description: slot.pendingReason,
            badge: slot.connectable && robotId !== null ? `ID ${robotId}` : '待验证',
            disabled: !slot.connectable,
            disabledReason: slot.pendingReason ?? `${slot.roleLabel} 暂不可用于连接`,
            meta: {
              robotType: slot.robotType,
              robotId,
              pendingVerification: Boolean(slot.pendingVerification)
            }
          }
        })
      },
      validate(value, values) {
        if (typeof value !== 'string' || !value) {
          return { ok: false, message: `请选择 ${ruleLabel} 支持的操控岗位` }
        }
        const slot = operatorRoleSlots.find(item => item.roleKey === value)
        if (!slot) {
          return { ok: false, message: `岗位 "${value}" 不在 ${ruleLabel} 允许范围内` }
        }
        if (!slot.connectable) {
          return {
            ok: false,
            message: slot.pendingReason ?? `${slot.roleLabel} 暂不可用于连接`
          }
        }
        const derived = deriveOperatorIdentityFromSlots(
          values.team,
          value,
          operatorRoleSlots,
          parseClientId
        )
        if (!derived) {
          return { ok: false, message: '所选阵营与岗位无法通过当前规则校验' }
        }
        return { ok: true }
      }
    },
    {
      key: 'clientId',
      label: '派生 Client ID（只读）',
      description: '由当前规则根据阵营与岗位自动派生，供 MQTT 连接使用，不可手动篡改。',
      kind: 'readonly',
      group: 'operator-identity',
      section: 'wizard',
      wizardStep: 'identity',
      required: false,
      defaultValue: '',
      deriveValue(values) {
        const derived = deriveOperatorIdentityFromSlots(
          values.team,
          values.roleKey,
          operatorRoleSlots,
          parseClientId
        )
        return derived?.clientId ?? ''
      }
    },
    {
      key: 'viewRobotName',
      label: '默认查看机器人',
      description: '独立于上方操控身份，可随时切换到其他机器人查看遥测数据。',
      kind: 'select',
      group: 'view-robot',
      section: 'wizard',
      wizardStep: 'identity',
      required: false,
      defaultValue: viewableRobots[0]?.name ?? '',
      options: viewableRobots.map(robot => ({
        value: robot.name,
        label: `${robot.name} (ID ${robot.id})`,
        meta: { robotId: robot.id, team: robot.team, robotType: robot.type }
      }))
    }
  ]

  return createRuleConfigSchema({
    ruleId,
    ruleLabel,
    version,
    groups: [...baseGroups, ...extraGroups],
    fields: [...baseFields, ...extraFields]
  })
}
