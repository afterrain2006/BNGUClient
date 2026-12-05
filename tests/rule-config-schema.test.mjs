import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const bundle = await build({
  stdin: {
    contents: `
      export {
        RM2026_CONFIG_SCHEMA,
        RM2026_OPERATOR_ROLE_SLOTS,
        RM2026_VIEWABLE_ROBOTS,
        parseRm2026ClientId
      } from '../rules/rm2026'
      export {
        RM2027_CONFIG_SCHEMA,
        RM2027_OPERATOR_ROLE_SLOTS,
        RM2027_VIEWABLE_ROBOTS,
        parseRm2027ClientId
      } from '../rules/rm2027'
      export { createCompetitionRuleConfigSchema } from '../core/rules/identitySchema'
      export { createCompetitionRuleManager, BUILTIN_COMPETITION_RULES } from '../src/app/competitionRules'
    `,
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    loader: 'ts'
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  tsconfig: fileURLToPath(new URL('../tsconfig.json', import.meta.url))
})

const {
  RM2026_CONFIG_SCHEMA,
  RM2027_CONFIG_SCHEMA,
  createCompetitionRuleConfigSchema,
  createCompetitionRuleManager,
  BUILTIN_COMPETITION_RULES
} = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`
)

function createMemoryStorage() {
  const data = new Map()
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, String(value)) },
    removeItem: key => { data.delete(key) }
  }
}

test('RM2026 and RM2027 public schemas expose groups, dependencies, dynamic options, validation, and derived Client ID', () => {
  // RM2026: red hero-1 -> clientId '1', blue aerial-6 -> clientId '106'
  const eval2026Red = RM2026_CONFIG_SCHEMA.evaluate({ team: 'red', roleKey: 'hero-1' })
  assert.equal(eval2026Red.valid, true)
  assert.equal(eval2026Red.derived.clientId, '1')
  assert.ok(
    eval2026Red.fields.roleKey.options.some(opt => opt.value === 'aerial-6' && opt.badge === 'ID 6')
  )

  const eval2026Blue = RM2026_CONFIG_SCHEMA.evaluate({ team: 'blue', roleKey: 'aerial-6' })
  assert.equal(eval2026Blue.valid, true)
  assert.equal(eval2026Blue.derived.clientId, '106')
  assert.ok(
    eval2026Blue.fields.roleKey.options.some(opt => opt.value === 'aerial-6' && opt.badge === 'ID 106')
  )

  // Missing roleKey fails validation with clear message and empty derived clientId
  const eval2026Empty = RM2026_CONFIG_SCHEMA.evaluate({ team: 'red', roleKey: '' })
  assert.equal(eval2026Empty.valid, false)
  assert.equal(eval2026Empty.derived.clientId, '')
  assert.ok(eval2026Empty.errors.roleKey)

  // Missing team triggers dependency blocking on roleKey
  const eval2026NoTeam = RM2026_CONFIG_SCHEMA.evaluate({ team: '', roleKey: 'hero-1' })
  assert.equal(eval2026NoTeam.valid, false)
  assert.equal(eval2026NoTeam.fields.roleKey.disabled, true)
  assert.equal(eval2026NoTeam.fields.roleKey.unmetDependencies.length, 1)

  // RM2027: heavy-1 is valid ('1' / '101'), commander-pending is disabled and rejected for connection
  const eval2027Heavy = RM2027_CONFIG_SCHEMA.evaluate({ team: 'blue', roleKey: 'heavy-1' })
  assert.equal(eval2027Heavy.valid, true)
  assert.equal(eval2027Heavy.derived.clientId, '101')

  const eval2027Pending = RM2027_CONFIG_SCHEMA.evaluate({ team: 'red', roleKey: 'commander-pending' })
  assert.equal(eval2027Pending.valid, false)
  assert.equal(eval2027Pending.derived.clientId, '')
  assert.match(eval2027Pending.errors.roleKey, /待实机验证|暂不提供/)
  const pendingOption = eval2027Pending.fields.roleKey.options.find(
    opt => opt.value === 'commander-pending'
  )
  assert.equal(pendingOption?.disabled, true)

  // Both schemas expose custom-settings optional groups/fields
  assert.ok(RM2026_CONFIG_SCHEMA.groups.some(g => g.section === 'custom-settings'))
  assert.ok(RM2027_CONFIG_SCHEMA.groups.some(g => g.section === 'custom-settings'))
})

test('competition rule manager supports registering a third test rule with custom schema fields and derived identity', () => {
  const customSlots = [
    {
      roleKey: 'scout-9',
      roleLabel: '9 号侦察',
      robotType: 'scout',
      redRobotId: 9,
      blueRobotId: 109,
      connectable: true
    }
  ]
  const customRobots = [
    { name: '红方9号侦察', id: 9, type: 'scout', team: 'red', roleLabel: '9 号侦察' },
    { name: '蓝方9号侦察', id: 109, type: 'scout', team: 'blue', roleLabel: '9 号侦察' }
  ]
  const parseCustomId = id => (id === '9' || id === '109' ? Number(id) : null)

  const customSchema = createCompetitionRuleConfigSchema({
    ruleId: 'rm2028-test',
    ruleLabel: 'RMUC 2028 Test',
    operatorRoleSlots: customSlots,
    viewableRobots: customRobots,
    parseClientId: parseCustomId,
    extraGroups: [
      {
        id: 'test-optional',
        title: '测试规则可选项',
        section: 'custom-settings'
      }
    ],
    extraFields: [
      {
        key: 'telemetryProfile',
        label: '遥测档位',
        kind: 'select',
        group: 'test-optional',
        section: 'custom-settings',
        required: false,
        defaultValue: 'balanced',
        options: [
          { value: 'balanced', label: '均衡' },
          { value: 'low-latency', label: '低延迟' }
        ]
      }
    ]
  })

  const manager = createCompetitionRuleManager({
    storage: createMemoryStorage(),
    rules: { ...BUILTIN_COMPETITION_RULES }
  })

  manager.registerRule({
    ...BUILTIN_COMPETITION_RULES.rm2027,
    id: 'rm2028-test',
    label: 'RMUC 2028 Test',
    configSchema: customSchema,
    operatorRoleSlots: customSlots,
    viewableRobots: customRobots,
    parseClientId: parseCustomId,
    parseIdentity: id => {
      const robotId = parseCustomId(id)
      return robotId === null ? null : { robotId, team: robotId < 100 ? 'red' : 'blue' }
    }
  })

  assert.equal(manager.registeredRules.value.some(r => r.id === 'rm2028-test'), true)
  assert.equal(manager.selectCompetitionRule('rm2028-test'), true)
  assert.equal(manager.activeRule.value.id, 'rm2028-test')

  const pos = manager.selectOperatorPosition('blue', 'scout-9')
  assert.equal(pos.clientId, '109')
  assert.equal(pos.displayLabel, '蓝方 9 号侦察')

  const evalResult = manager.activeRule.value.configSchema.evaluate({
    team: 'blue',
    roleKey: 'scout-9',
    telemetryProfile: 'low-latency'
  })
  assert.equal(evalResult.valid, true)
  assert.equal(evalResult.derived.clientId, '109')
  assert.equal(evalResult.values.telemetryProfile, 'low-latency')
})
