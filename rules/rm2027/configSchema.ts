import { createCompetitionRuleConfigSchema } from '@core/rules/identitySchema'
import type { RuleConfigSchema } from '@core/rules/configSchema'
import type { Rm2027OperatorRoleSlot, Rm2027ViewableRobotEntry } from './index'

export function createRm2027ConfigSchema(params: {
  ruleId: string
  ruleLabel: string
  operatorRoleSlots: readonly Rm2027OperatorRoleSlot[]
  viewableRobots: readonly Rm2027ViewableRobotEntry[]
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
        id: 'rm2027-optional-preferences',
        title: 'RMUC 2027 可选偏好',
        description: '仅作用于 RMUC 2027 规则的界面与遥测展示偏好，不影响连接校验。',
        section: 'custom-settings'
      }
    ],
    extraFields: [
      {
        key: 'showZoneControlSummary',
        label: '显示阵地控制度与据点摘要',
        description: '在驾驶舱顶部比赛状态栏展示 RMUC 2027 基地/前哨阵地状态与累计控制度。',
        kind: 'boolean',
        group: 'rm2027-optional-preferences',
        section: 'custom-settings',
        required: false,
        defaultValue: true
      },
      {
        key: 'defaultShooterMode',
        label: '步兵默认发射模式',
        description: '打开步兵性能面板时的默认预选发射机构模式。',
        kind: 'select',
        group: 'rm2027-optional-preferences',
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
        group: 'rm2027-optional-preferences',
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
