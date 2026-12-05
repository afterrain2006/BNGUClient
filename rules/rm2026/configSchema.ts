import { createCompetitionRuleConfigSchema } from '@core/rules/identitySchema'
import type { RuleConfigSchema } from '@core/rules/configSchema'
import type { Rm2026OperatorRoleSlot, Rm2026ViewableRobotEntry } from './index'

export function createRm2026ConfigSchema(params: {
  ruleId: string
  ruleLabel: string
  operatorRoleSlots: readonly Rm2026OperatorRoleSlot[]
  viewableRobots: readonly Rm2026ViewableRobotEntry[]
  parseClientId: (clientId: string) => number | null
}): RuleConfigSchema {
  return createCompetitionRuleConfigSchema({
    ruleId: params.ruleId,
    ruleLabel: params.ruleLabel,
    version: 1,
    operatorRoleSlots: params.operatorRoleSlots,
    viewableRobots: params.viewableRobots,
    parseClientId: params.parseClientId,
    extraGroups: [
      {
        id: 'rm2026-optional-preferences',
        title: 'RMUC 2026 可选偏好',
        description: '仅作用于 RMUC 2026 规则的界面与默认性能偏好，不影响连接校验。',
        section: 'custom-settings'
      }
    ],
    extraFields: [
      {
        key: 'defaultHeroMode',
        label: '英雄默认整车模式',
        description: '打开英雄性能面板时的默认预选模式。',
        kind: 'select',
        group: 'rm2026-optional-preferences',
        section: 'custom-settings',
        required: false,
        defaultValue: 'melee',
        options: [
          { value: 'melee', label: '近战优先' },
          { value: 'ranged', label: '远程优先' }
        ]
      },
      {
        key: 'defaultShooterMode',
        label: '步兵默认发射模式',
        description: '打开步兵性能面板时的默认预选发射机构模式。',
        kind: 'select',
        group: 'rm2026-optional-preferences',
        section: 'custom-settings',
        required: false,
        defaultValue: 'cooling',
        options: [
          { value: 'cooling', label: '冷却优先' },
          { value: 'burst', label: '爆发优先' }
        ]
      },
      {
        key: 'defaultChassisMode',
        label: '步兵默认底盘模式',
        description: '打开步兵性能面板时的默认预选底盘系统模式。',
        kind: 'select',
        group: 'rm2026-optional-preferences',
        section: 'custom-settings',
        required: false,
        defaultValue: 'health',
        options: [
          { value: 'health', label: '血量优先' },
          { value: 'power', label: '功率优先' }
        ]
      }
    ]
  })
}
