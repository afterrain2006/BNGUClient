import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import protobuf from 'protobufjs/light.js'

const proto2026 = JSON.parse(
  readFileSync(new URL('../rules/rm2026/generated/mqtt-proto.json', import.meta.url), 'utf8')
)
const proto2027 = JSON.parse(
  readFileSync(new URL('../rules/rm2027/generated/mqtt-proto.json', import.meta.url), 'utf8')
)
const root2026 = protobuf.Root.fromJSON(proto2026)
const root2027 = protobuf.Root.fromJSON(proto2027)

const bundle = await build({
  stdin: {
    contents: `
      export { createPinia, setActivePinia } from 'pinia'
      export * from './rules/rm2026/index.ts'
      export * from './rules/rm2027/index.ts'
      export * from './src/app/competitionRules.ts'
      export { createRm2026RuleLifecycle, createMqttSessionController } from './src/app/mqttSessionLifecycle.ts'
      export { createActiveCompetitionControlRule, createClientControlOutput } from './src/app/clientControlOutput.ts'
      export { useRobotStore } from './src/state/telemetry/robotStore.ts'
      export { useMatchStore } from './src/state/telemetry/matchStore.ts'
      export { useCustomDataStore } from './src/state/telemetry/customDataStore.ts'
      export { useConnectionStore } from './src/state/telemetry/connectionStore.ts'
      export { useRobotSelectionStore } from './src/state/ui/robotSelectionStore.ts'
    `,
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    loader: 'ts'
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  tsconfig: fileURLToPath(new URL('../tsconfig.json', import.meta.url))
})

const testModule = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`
)

async function loadTestBundle() {
  return testModule
}

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null
    },
    setItem(key, value) {
      map.set(key, String(value))
    },
    removeItem(key) {
      map.delete(key)
    }
  }
}

function encode(root, typeName, payload) {
  const Type = root.lookupType(typeName)
  return Type.encode(Type.fromObject(payload)).finish()
}

test('first launch or upgrade without valid rule record defaults to RMUC 2027 and persists explicit selection across restart', async () => {
  const {
    COMPETITION_RULE_STORAGE_KEY,
    OPERATOR_POSITIONS_STORAGE_KEY,
    createCompetitionRuleManager
  } = await loadTestBundle()

  // 1. Fresh launch -> defaults to rm2027 with no operator position selected
  const storage = createMemoryStorage()
  const firstSession = createCompetitionRuleManager({ storage })
  assert.equal(firstSession.state.activeRuleId, 'rm2027')
  assert.equal(firstSession.activeRule.value.label, 'RMUC 2027')
  assert.equal(firstSession.activeOperatorPosition.value, null)

  // 2. Upgrade with invalid/corrupted rule record -> defaults to rm2027
  const corruptedStorage = createMemoryStorage({
    [COMPETITION_RULE_STORAGE_KEY]: JSON.stringify({ ruleId: 'rm2025-legacy' })
  })
  const upgradedSession = createCompetitionRuleManager({ storage: corruptedStorage })
  assert.equal(upgradedSession.state.activeRuleId, 'rm2027')

  // 3. Switch to rm2026 and select positions in both rules -> remembered across restart
  firstSession.selectOperatorPosition('blue', 'infantry-3') // RM2027 蓝方 3 号步兵 (103)
  assert.equal(firstSession.activeOperatorPosition.value?.robotId, 103)
  assert.equal(firstSession.activeOperatorPosition.value?.displayLabel, '蓝方 3 号步兵')

  firstSession.selectCompetitionRule('rm2026')
  assert.equal(firstSession.state.activeRuleId, 'rm2026')
  assert.equal(firstSession.activeOperatorPosition.value, null)

  firstSession.selectOperatorPosition('red', 'hero-1') // RM2026 红方 1 号英雄 (1)
  assert.equal(firstSession.activeOperatorPosition.value?.robotId, 1)
  assert.equal(firstSession.activeOperatorPosition.value?.displayLabel, '红方 1 号英雄')

  // 4. Simulate app restart with same storage
  const restartedSession = createCompetitionRuleManager({ storage })
  assert.equal(restartedSession.state.activeRuleId, 'rm2026')
  assert.equal(restartedSession.activeOperatorPosition.value?.displayLabel, '红方 1 号英雄')
  assert.equal(restartedSession.activeOperatorPosition.value?.robotId, 1)

  // Switch back to rm2027 -> remembers 蓝方 3 号步兵 (103)
  restartedSession.selectCompetitionRule('rm2027')
  assert.equal(restartedSession.activeOperatorPosition.value?.displayLabel, '蓝方 3 号步兵')
  assert.equal(restartedSession.activeOperatorPosition.value?.robotId, 103)

  // 5. Upgrade validation: 2026 红方 1 号英雄 must NEVER become 2027 红方 1 号重装
  const upgradePositionStorage = createMemoryStorage({
    [COMPETITION_RULE_STORAGE_KEY]: JSON.stringify({ ruleId: 'rm2027' }),
    [OPERATOR_POSITIONS_STORAGE_KEY]: JSON.stringify({
      rm2026: {
        ruleId: 'rm2026',
        team: 'red',
        roleKey: 'hero-1',
        roleLabel: '1 号英雄',
        robotType: 'hero',
        robotId: 1,
        clientId: '1',
        displayLabel: '红方 1 号英雄'
      },
      // Simulate legacy/mismatched 2026 hero entry placed under rm2027
      rm2027: {
        ruleId: 'rm2027',
        team: 'red',
        roleKey: 'hero-1',
        roleLabel: '1 号英雄',
        robotType: 'hero',
        robotId: 1,
        clientId: '1',
        displayLabel: '红方 1 号英雄'
      }
    })
  })
  const migratedManager = createCompetitionRuleManager({ storage: upgradePositionStorage })
  assert.equal(migratedManager.state.activeRuleId, 'rm2027')
  assert.equal(migratedManager.activeOperatorPosition.value, null)

  // Also verify tampering roleLabel='1 号英雄' with roleKey='heavy-1' is rejected
  const tamperedStorage = createMemoryStorage({
    [COMPETITION_RULE_STORAGE_KEY]: JSON.stringify({ ruleId: 'rm2027' }),
    [OPERATOR_POSITIONS_STORAGE_KEY]: JSON.stringify({
      rm2027: {
        ruleId: 'rm2027',
        team: 'red',
        roleKey: 'heavy-1',
        roleLabel: '1 号英雄',
        robotId: 1,
        clientId: '1'
      }
    })
  })
  const tamperedManager = createCompetitionRuleManager({ storage: tamperedStorage })
  assert.equal(tamperedManager.activeOperatorPosition.value, null)
})

test('RMUC 2026 and RMUC 2027 operator positions, IDs, independent view robot, and pending 2027 commander', async () => {
  const {
    createPinia,
    setActivePinia,
    createCompetitionRuleManager,
    useRobotSelectionStore
  } = await loadTestBundle()
  setActivePinia(createPinia())

  const manager = createCompetitionRuleManager({ storage: createMemoryStorage() })
  const viewSelection = useRobotSelectionStore()

  // Verify RMUC 2027 ground operator positions: 1号重装 (1/101), 3号步兵 (3/103), 4号步兵 (4/104)
  assert.deepEqual(
    manager.activeRule.value.operatorRoleSlots.map(s => ({
      roleKey: s.roleKey,
      roleLabel: s.roleLabel,
      red: s.redRobotId,
      blue: s.blueRobotId,
      connectable: s.connectable
    })),
    [
      { roleKey: 'heavy-1', roleLabel: '1 号重装', red: 1, blue: 101, connectable: true },
      { roleKey: 'infantry-3', roleLabel: '3 号步兵', red: 3, blue: 103, connectable: true },
      { roleKey: 'infantry-4', roleLabel: '4 号步兵', red: 4, blue: 104, connectable: true },
      { roleKey: 'commander-pending', roleLabel: '指挥手（待验证）', red: null, blue: null, connectable: false }
    ]
  )

  // 2027 Commander must not be connectable
  assert.throws(
    () => manager.selectOperatorPosition('red', 'commander-pending'),
    /指挥手.*待实机验证/
  )

  // Select Red 1号重装 -> ID 1
  const redHeavy = manager.selectOperatorPosition('red', 'heavy-1')
  assert.equal(redHeavy.robotId, 1)
  assert.equal(redHeavy.clientId, '1')
  assert.equal(redHeavy.displayLabel, '红方 1 号重装')

  // Select Blue 4号步兵 -> ID 104
  const blueInf4 = manager.selectOperatorPosition('blue', 'infantry-4')
  assert.equal(blueInf4.robotId, 104)
  assert.equal(blueInf4.clientId, '104')
  assert.equal(blueInf4.displayLabel, '蓝方 4 号步兵')

  // Switching viewed robot must NEVER change activeOperatorPosition
  await viewSelection.selectRobot('红方7号哨兵')
  assert.equal(viewSelection.selectedRobotId, 7)
  assert.equal(manager.activeOperatorPosition.value?.robotId, 104)
  assert.equal(manager.activeOperatorPosition.value?.displayLabel, '蓝方 4 号步兵')
})

test('distinguishable 2026 vs 2027 mock packets verify decoding switches for GlobalUnitStatus, RobotDynamicStatus, RobotModuleStatus, and RobotStaticStatus', async () => {
  const {
    createPinia,
    setActivePinia,
    createRm2026Rule,
    createRm2027Rule,
    useRobotStore,
    useMatchStore
  } = await loadTestBundle()

  // 1. GlobalUnitStatus: same field numbers with changed meanings + Red/Blue outpost mapping + [1,3,4,7] health list
  const globalPacket2026 = encode(root2026, 'GlobalUnitStatus', {
    baseHealth: 4500,
    baseStatus: 1,
    baseShield: 2, // 2026: shield value 2
    outpostHealth: 1200, // 2026: ally outpost health
    outpostStatus: 1, // 2026: rotating
    enemyBaseHealth: 3800,
    enemyBaseStatus: 2,
    enemyBaseShield: 1, // 2026: enemy shield value 1
    enemyOutpostHealth: 650, // 2026: enemy outpost health
    enemyOutpostStatus: 3, // 2026: destroyed
    robotHealth: [500, 300, 250, 240, 400, 480, 290, 210, 200, 380], // 10 values: 1,2,3,4,7
    robotBullets: [100, 200, 150],
    totalDamageAlly: 1800,
    totalDamageEnemy: 1200
  })

  const globalPacket2027 = encode(root2027, 'GlobalUnitStatus', {
    baseHealth: 4500,
    baseStatus: 1,
    baseShield: 2, // 2027: 己方基地阵地控制状态 2=被对方临时控制
    outpost_RHealth: 1200, // 2027: R 前哨站当前血量 (固定红方)
    outpost_RStatus: 4, // 2027: R 前哨阵地控制状态 4=被对方完全控制
    enemyBaseHealth: 3800,
    enemyBaseStatus: 2,
    enemyBaseShield: 1, // 2027: 对方基地阵地控制状态 1=被对方完全控制
    outpost_BHealth: 650, // 2027: B 前哨站当前血量 (固定蓝方)
    outpost_BStatus: 2, // 2027: B 前哨阵地控制状态 2=被己方临时控制
    robotHealth: [600, 250, 240, 400, 550, 210, 200, 380], // 8 values: 己方 1,3,4,7 再对方 1,3,4,7
    robotBullets: [100, 200, 150],
    totalDamageAlly: 1800,
    totalDamageEnemy: 1200,
    total_CPAlly: 145, // 2027: 己方累计控制度
    total_CPEnemy: 95 // 2027: 对方累计控制度
  })

  // Test from Blue perspective (selfRobotId = 101) to prove Red/Blue outpost mapping difference!
  setActivePinia(createPinia())
  const robots2026 = useRobotStore()
  const match2026 = useMatchStore()
  const rule2026Blue = createRm2026Rule({ selfRobotId: 101 })
  for (const update of rule2026Blue.handle({ topic: 'GlobalUnitStatus', payload: globalPacket2026 })) {
    if ('scope' in update && update.scope === 'match') match2026.applyUpdate(update)
    else if (!('scope' in update)) robots2026.applyUpdate(update)
  }
  // In 2026 (Blue perspective): field 3/8 are numeric shields, field 4 (1200) is Blue (ally) outpost, field 9 (650) is Red (enemy) outpost
  assert.equal(match2026.state.teams.blue.baseShield, 2)
  assert.equal(match2026.state.teams.red.baseShield, 1)
  assert.equal(match2026.state.teams.blue.baseZoneControl, undefined)
  assert.equal(match2026.state.teams.blue.outpostHealth, 1200)
  assert.equal(match2026.state.teams.red.outpostHealth, 650)
  assert.equal(robots2026.getRobot(102)?.combat.currentHealth, 300) // 2026 has #2 engineer

  // Now decode 2027 packet from Blue perspective (selfRobotId = 101)
  setActivePinia(createPinia())
  const robots2027Blue = useRobotStore()
  const match2027Blue = useMatchStore()
  const rule2027Blue = createRm2027Rule({ selfRobotId: 101 })
  for (const update of rule2027Blue.handle({ topic: 'GlobalUnitStatus', payload: globalPacket2027 })) {
    if ('scope' in update && update.scope === 'match') match2027Blue.applyUpdate(update)
    else if (!('scope' in update)) robots2027Blue.applyUpdate(update)
  }
  // In 2027 (Blue perspective, ally=blue, enemy=red):
  // - field 3 (base_shield=2 -> 对方临时控制) => teams.blue.baseZoneControl === 'red-temporary'
  // - field 8 (enemy_base_shield=1 -> 对方完全控制) => teams.red.baseZoneControl === 'red-full'
  // - field 4 (outpost_R_health=1200) => ALWAYS teams.red.outpostHealth === 1200
  // - field 9 (outpost_B_health=650) => ALWAYS teams.blue.outpostHealth === 650
  // - field 5 (outpost_R_status=4 -> 对方完全控制) => teams.red.outpostZoneControl === 'red-full'
  // - field 10 (outpost_B_status=2 -> 己方临时控制) => teams.blue.outpostZoneControl === 'blue-temporary'
  // - field 15/16 => teams.blue.controlDegree === 145, teams.red.controlDegree === 95
  assert.equal(match2027Blue.state.teams.blue.baseShield, undefined)
  assert.equal(match2027Blue.state.teams.red.baseShield, undefined)
  assert.equal(match2027Blue.state.teams.blue.baseZoneControl, 'red-temporary')
  assert.equal(match2027Blue.state.teams.red.baseZoneControl, 'red-full')
  assert.equal(match2027Blue.state.teams.red.outpostHealth, 1200)
  assert.equal(match2027Blue.state.teams.blue.outpostHealth, 650)
  assert.equal(match2027Blue.state.teams.red.outpostZoneControl, 'red-full')
  assert.equal(match2027Blue.state.teams.blue.outpostZoneControl, 'blue-temporary')
  assert.equal(match2027Blue.state.teams.blue.controlDegree, 145)
  assert.equal(match2027Blue.state.teams.red.controlDegree, 95)

  // Verify 2027 robot_health order from Blue perspective: ally [101, 103, 104, 107] then enemy [1, 3, 4, 7]
  assert.equal(robots2027Blue.getRobot(101)?.combat.currentHealth, 600)
  assert.equal(robots2027Blue.getRobot(102), undefined)
  assert.equal(robots2027Blue.getRobot(103)?.combat.currentHealth, 250)
  assert.equal(robots2027Blue.getRobot(104)?.combat.currentHealth, 240)
  assert.equal(robots2027Blue.getRobot(107)?.combat.currentHealth, 400)
  assert.equal(robots2027Blue.getRobot(1)?.combat.currentHealth, 550)
  assert.equal(robots2027Blue.getRobot(2), undefined)
  assert.equal(robots2027Blue.getRobot(3)?.combat.currentHealth, 210)
  assert.equal(robots2027Blue.getRobot(4)?.combat.currentHealth, 200)
  assert.equal(robots2027Blue.getRobot(7)?.combat.currentHealth, 380)

  // Also verify 2027 GlobalUnitStatus from Red perspective (selfRobotId = 1)
  setActivePinia(createPinia())
  const robots2027Red = useRobotStore()
  const match2027Red = useMatchStore()
  const rule2027Red = createRm2027Rule({ selfRobotId: 1 })
  for (const update of rule2027Red.handle({ topic: 'GlobalUnitStatus', payload: globalPacket2027 })) {
    if ('scope' in update && update.scope === 'match') match2027Red.applyUpdate(update)
    else if (!('scope' in update)) robots2027Red.applyUpdate(update)
  }
  assert.equal(match2027Red.state.teams.red.baseZoneControl, 'blue-temporary')
  assert.equal(match2027Red.state.teams.blue.baseZoneControl, 'blue-full')
  assert.equal(match2027Red.state.teams.red.outpostHealth, 1200)
  assert.equal(match2027Red.state.teams.blue.outpostHealth, 650)
  assert.equal(match2027Red.state.teams.red.outpostZoneControl, 'blue-full')
  assert.equal(match2027Red.state.teams.blue.outpostZoneControl, 'red-temporary')
  assert.equal(match2027Red.state.teams.red.controlDegree, 145)
  assert.equal(match2027Red.state.teams.blue.controlDegree, 95)
  assert.equal(robots2027Red.getRobot(1)?.combat.currentHealth, 600)
  assert.equal(robots2027Red.getRobot(3)?.combat.currentHealth, 250)
  assert.equal(robots2027Red.getRobot(4)?.combat.currentHealth, 240)
  assert.equal(robots2027Red.getRobot(7)?.combat.currentHealth, 400)
  assert.equal(robots2027Red.getRobot(101)?.combat.currentHealth, 550)
  assert.equal(robots2027Red.getRobot(103)?.combat.currentHealth, 210)
  assert.equal(robots2027Red.getRobot(104)?.combat.currentHealth, 200)
  assert.equal(robots2027Red.getRobot(107)?.combat.currentHealth, 380)

  // 2. Same wire bytes for RobotDynamicStatus (field 4: current_chassis_energy in 2026 vs reserved in 2027)
  const dynamicBytes = encode(root2026, 'RobotDynamicStatus', {
    currentHealth: 500,
    currentHeat: 40,
    currentChassisEnergy: 88,
    currentBufferEnergy: 60,
    remainingAmmo: 120
  })
  const dyn2026 = createRm2026Rule({ selfRobotId: 1 }).handle({
    topic: 'RobotDynamicStatus',
    payload: dynamicBytes
  })[0]
  const dyn2027 = createRm2027Rule({ selfRobotId: 1 }).handle({
    topic: 'RobotDynamicStatus',
    payload: dynamicBytes
  })[0]
  assert.equal(dyn2026.combat.currentChassisEnergy, 88)
  assert.equal(dyn2027.combat.currentChassisEnergy, undefined)
  assert.equal(dyn2027.combat.currentBufferEnergy, 60)

  // 3. Same wire bytes for RobotModuleStatus (field 11: laser_detection_module in 2026 vs modular_42mm in 2027; value 2)
  const moduleBytes = encode(root2026, 'RobotModuleStatus', {
    powerManager: 1,
    smallShooter: 2,
    laserDetectionModule: 1
  })
  const mod2026 = createRm2026Rule({ selfRobotId: 1 }).handle({
    topic: 'RobotModuleStatus',
    payload: moduleBytes
  })[0]
  const mod2027 = createRm2027Rule({ selfRobotId: 1 }).handle({
    topic: 'RobotModuleStatus',
    payload: moduleBytes
  })[0]
  assert.equal(mod2026.modules.laserDetectionModule, 'online')
  assert.equal(mod2026.modules.modular42mm, undefined)
  assert.equal(mod2026.modules.smallShooter, 'unknown')
  assert.equal(mod2027.modules.modular42mm, 'online')
  assert.equal(mod2027.modules.laserDetectionModule, undefined)
  assert.equal(mod2027.modules.smallShooter, 'offline')

  // 4. Same wire bytes for RobotStaticStatus (performanceSystemShooter=3, performanceSystemChassis=4)
  const staticBytes = encode(root2026, 'RobotStaticStatus', {
    connectionState: 1,
    fieldState: 0,
    aliveState: 1,
    robotId: 1,
    robotType: 1,
    performanceSystemShooter: 3,
    performanceSystemChassis: 4,
    level: 2,
    maxHealth: 600
  })
  const stat2026 = createRm2026Rule({ selfRobotId: 1 }).handle({
    topic: 'RobotStaticStatus',
    payload: staticBytes
  })[0]
  const stat2027 = createRm2027Rule({ selfRobotId: 1 }).handle({
    topic: 'RobotStaticStatus',
    payload: staticBytes
  })[0]
  assert.equal(stat2026.configuration.shooterPerformance, 'melee')
  assert.equal(stat2026.configuration.chassisPerformance, 'ranged')
  assert.equal(stat2027.configuration.shooterPerformance, 'unknown')
  assert.equal(stat2027.configuration.chassisPerformance, 'unknown')

  // 5. GameStatus 2027 stage, winner, endReason
  const game2027 = createRm2027Rule({ selfRobotId: 1 }).handle({
    topic: 'GameStatus',
    payload: encode(root2027, 'GameStatus', {
      currentRound: 2,
      totalRounds: 3,
      redScore: 1,
      blueScore: 1,
      currentStage: 4,
      stageCountdownSec: 215,
      stageElapsedSec: 85,
      isPaused: false,
      gameResult: 1,
      endReason: 2
    })
  })[0]
  assert.equal(game2027.status.stage, 'fighting')
  assert.equal(game2027.status.winner, 'red')
  assert.equal(game2027.status.endReason, 'control-degree')
})

test('command encoding switches with active rule and disables unverified 2027 commands', async () => {
  const { createCompetitionRuleManager } = await loadTestBundle()
  const manager = createCompetitionRuleManager({ storage: createMemoryStorage() })

  // Default is rm2027
  assert.equal(manager.state.activeRuleId, 'rm2027')
  assert.equal(manager.isActiveRuleCommandEnabled('KeyboardMouseControl'), true)
  assert.equal(manager.isActiveRuleCommandEnabled('RobotPerformanceSelectionCommand'), true)
  assert.equal(manager.isActiveRuleCommandEnabled('HeroDeployModeEventCommand'), false)
  assert.equal(manager.isActiveRuleCommandEnabled('CommonCommand'), false)
  assert.equal(manager.isActiveRuleCommandEnabled('RuneActivateCommand'), false)

  // Verified 2027 infantry performance command (1..2) succeeds
  const perf2027 = await manager.encodeActiveRuleCommand('RobotPerformanceSelectionCommand', {
    shooter: 1,
    chassis: 2
  })
  assert.ok(perf2027.byteLength > 0)

  // 2026 Hero mode (3/4) is rejected in 2027
  await assert.rejects(
    () =>
      manager.encodeActiveRuleCommand('RobotPerformanceSelectionCommand', {
        shooter: 3,
        chassis: 3
      }),
    /RM2027 supports 1=cooling, 2=burst/
  )

  // Removed and unverified 2027 commands are rejected
  await assert.rejects(
    () => manager.encodeActiveRuleCommand('HeroDeployModeEventCommand', { mode: 1 }),
    /not supported in RMUC 2027/
  )
  await assert.rejects(
    () => manager.encodeActiveRuleCommand('CommonCommand', { cmdType: 1, param: 100 }),
    /pending verification and disabled in RMUC 2027/
  )

  // Switch to rm2026 -> HeroDeployModeEventCommand and shooter=3 succeed
  manager.selectCompetitionRule('rm2026')
  assert.equal(manager.isActiveRuleCommandEnabled('HeroDeployModeEventCommand'), true)
  assert.equal(manager.isActiveRuleCommandEnabled('CommonCommand'), true)
  const heroBytes = await manager.encodeActiveRuleCommand('HeroDeployModeEventCommand', { mode: 1 })
  assert.ok(heroBytes.byteLength > 0)
  const perf2026 = await manager.encodeActiveRuleCommand('RobotPerformanceSelectionCommand', {
    shooter: 3,
    chassis: 3
  })
  assert.ok(perf2026.byteLength > 0)
})

test('switching rule or operator position while connected stops old session and blocks stale messages and stale control frames', async () => {
  const {
    createPinia,
    setActivePinia,
    createCompetitionRuleManager,
    createRm2026RuleLifecycle,
    createActiveCompetitionControlRule,
    useRobotStore,
    useMatchStore,
    useCustomDataStore,
    useConnectionStore
  } = await loadTestBundle()
  setActivePinia(createPinia())

  const manager = createCompetitionRuleManager({ storage: createMemoryStorage() })
  const robotStore = useRobotStore()
  const matchStore = useMatchStore()
  const customStore = useCustomDataStore()
  const connectionStore = useConnectionStore()

  // Start in RMUC 2026 with Red 1号英雄 (clientId = '1')
  manager.selectCompetitionRule('rm2026')
  manager.selectOperatorPosition('red', 'hero-1')

  const activeListeners = []
  const stoppedListeners = []
  const lifecycle = createRm2026RuleLifecycle(
    async rule => {
      activeListeners.push(rule)
      const idx = activeListeners.length - 1
      return () => stoppedListeners.push(idx)
    },
    () => {
      robotStore.clearSession()
      matchStore.reset()
      customStore.clear()
    },
    team => {
      connectionStore.perspectiveTeam = team
    },
    () => manager.activeRule.value
  )

  let controlReleasedCount = 0
  let mqttDisconnectedCount = 0
  manager.onRuleOrPositionSwitch(() => {
    controlReleasedCount += 1
    lifecycle.stopSession()
    connectionStore.connected = false
    connectionStore.activeClientId = null
    connectionStore.perspectiveTeam = null
    mqttDisconnectedCount += 1
  })

  // Connect session 1 (RM2026, clientId '1')
  connectionStore.connected = true
  connectionStore.activeClientId = '1'
  lifecycle.reconcile({ revision: 1, connected: true, clientId: '1', status: 'connected' })
  await Promise.resolve()
  assert.equal(activeListeners.length, 1)

  const oldListener = activeListeners[0]
  const msg2026 = {
    topic: 'RobotDynamicStatus',
    payload: encode(root2026, 'RobotDynamicStatus', {
      currentHealth: 450,
      currentChassisEnergy: 99
    })
  }
  for (const update of oldListener.handle(msg2026)) {
    robotStore.applyUpdate(update)
  }
  assert.equal(robotStore.getRobot(1)?.combat.currentHealth, 450)
  assert.equal(robotStore.getRobot(1)?.combat.currentChassisEnergy, 99)

  // Prepare an in-flight control frame that starts encoding BEFORE the rule switch
  let releaseSlowEncode
  const slowRuleManager = {
    state: manager.state,
    activeRule: {
      value: {
        createControlRule: () => ({
          inputPolicy: { keys: ['KeyW'], frameRateHz: 75, idleHeartbeatMs: 250 },
          async encode() {
            await new Promise(resolve => {
              releaseSlowEncode = resolve
            })
            return [{ topic: 'KeyboardMouseControl', payload: new Uint8Array([1, 2, 3]), qos: 0, retain: false }]
          }
        })
      }
    }
  }
  const controlRule = createActiveCompetitionControlRule(slowRuleManager)
  const inFlightControlPromise = controlRule.encode({
    pressedKeys: new Set(['KeyW']),
    mouse: { deltaX: 10, deltaY: 0, wheelSteps: 0 },
    buttons: { left: true, right: false, middle: false }
  })

  // Now switch rule to RMUC 2027 while connected!
  manager.selectCompetitionRule('rm2027')

  // Verify control exited, old connection stopped, and session stores cleared
  assert.equal(controlReleasedCount, 1)
  assert.equal(mqttDisconnectedCount, 1)
  assert.deepEqual(stoppedListeners, [0])
  assert.equal(connectionStore.connected, false)
  assert.equal(connectionStore.activeClientId, null)
  assert.deepEqual(Object.keys(robotStore.robots), [])

  // Verify late message arriving on the old listener is dropped and cannot enter the new session
  const staleUpdates = oldListener.handle(msg2026)
  assert.deepEqual(staleUpdates, [])
  assert.deepEqual(Object.keys(robotStore.robots), [])

  // Verify in-flight control frame from the old session is dropped when it finishes encoding
  releaseSlowEncode()
  const staleControlMessages = await inFlightControlPromise
  assert.deepEqual(staleControlMessages, [])
})

test('regression: season switch during auto-reconnect without 2027 position cleans up reconnecting session and never lets 2027 take over recovered old connection', async () => {
  const {
    createPinia,
    setActivePinia,
    createCompetitionRuleManager,
    createMqttSessionController,
    useRobotStore,
    useMatchStore,
    useCustomDataStore,
    useConnectionStore
  } = await loadTestBundle()
  setActivePinia(createPinia())

  const manager = createCompetitionRuleManager({ storage: createMemoryStorage() })
  const robotStore = useRobotStore()
  const matchStore = useMatchStore()
  const customStore = useCustomDataStore()
  const connectionStore = useConnectionStore()

  let backendRevision = 0
  let currentBackendStatus = {
    revision: 0,
    status: 'disconnected',
    connected: false,
    reconnectAttempt: 0,
    clientId: null
  }
  const connectCalls = []
  let disconnectCalls = 0
  let resolvePendingDisconnect = null
  const activeRuleRunners = []

  const controller = createMqttSessionController({
    ruleManager: manager,
    transport: {
      async connect(config) {
        connectCalls.push(config)
        backendRevision += 1
        currentBackendStatus = {
          revision: backendRevision,
          status: 'connected',
          connected: true,
          reconnectAttempt: 0,
          clientId: config.clientId
        }
        return { success: true }
      },
      async disconnect() {
        disconnectCalls += 1
        if (resolvePendingDisconnect !== 'immediate') {
          await new Promise(resolve => {
            resolvePendingDisconnect = resolve
          })
        }
        backendRevision += 1
        currentBackendStatus = {
          revision: backendRevision,
          status: 'disconnected',
          connected: false,
          reconnectAttempt: 0,
          clientId: null
        }
        return { success: true }
      },
      async getStatus() {
        return { ...currentBackendStatus }
      }
    },
    startRule: async rule => {
      const entry = { rule, active: true }
      activeRuleRunners.push(entry)
      return () => {
        entry.active = false
      }
    },
    invalidateSessionData: () => {
      robotStore.clearSession()
      matchStore.reset()
      customStore.clear()
      connectionStore.resetSession()
    },
    onSessionTeamChange: team => {
      connectionStore.perspectiveTeam = team
    },
    onConnectionStateChange: snap => {
      connectionStore.connected = snap.connected
      connectionStore.activeClientId = snap.connected ? snap.activeClientId : null
      if (!snap.connected) connectionStore.perspectiveTeam = null
    }
  })

  // 1. Select RMUC 2026 红方 1 号英雄 (ID 1) and connect
  manager.selectCompetitionRule('rm2026')
  manager.selectOperatorPosition('red', 'hero-1')
  const firstConnect = await controller.connect({ host: '127.0.0.1', port: 3333 })
  assert.equal(firstConnect.success, true)
  assert.equal(controller.state.status, 'connected')
  assert.equal(connectionStore.connected, true)
  assert.equal(connectionStore.activeClientId, '1')
  assert.equal(activeRuleRunners.length, 1)
  assert.equal(activeRuleRunners[0].active, true)
  assert.equal(controller.armControl(), true)
  assert.equal(controller.state.controlArmed, true)

  // 2. Old connection drops into auto-reconnect ("reconnecting")
  backendRevision += 1
  currentBackendStatus = {
    revision: backendRevision,
    status: 'reconnecting',
    connected: false,
    reconnectAttempt: 1,
    clientId: null
  }
  controller.reconcileStatus(currentBackendStatus)
  assert.equal(controller.state.status, 'reconnecting')
  assert.equal(connectionStore.connected, false)
  assert.equal(controller.state.controlArmed, false)
  assert.equal(activeRuleRunners[0].active, false)

  // 3. Switch to RMUC 2027 (where no operator position is selected!) while in auto-reconnect
  manager.selectCompetitionRule('rm2027')
  assert.equal(manager.state.activeRuleId, 'rm2027')
  assert.equal(manager.activeOperatorPosition.value, null)

  // Must include auto-reconnecting session in teardown cleanup!
  assert.equal(disconnectCalls, 1)
  assert.equal(controller.state.teardownInProgress, true)
  assert.equal(controller.state.status, 'disconnected')

  // Pause new connection requests before old connection exits
  const pausedAttempt = await controller.connect({ host: '127.0.0.1', port: 3333 })
  assert.equal(pausedAttempt.success, false)
  assert.equal(pausedAttempt.reason, 'paused-by-teardown')
  assert.equal(connectCalls.length, 1)

  // 4. Simulate the old connection recovering before/as teardown completes (clientId = '1')
  backendRevision += 1
  const lateRecoveredStatus = {
    revision: backendRevision,
    status: 'connected',
    connected: true,
    reconnectAttempt: 0,
    clientId: '1'
  }
  controller.reconcileStatus(lateRecoveredStatus)

  // RMUC 2027 must NEVER take over the recovered old connection!
  assert.equal(controller.state.connected, false)
  assert.equal(controller.state.status, 'disconnected')
  assert.equal(connectionStore.connected, false)
  assert.equal(connectionStore.activeClientId, null)
  assert.equal(activeRuleRunners.length, 1) // no 2027 rule listener started!
  assert.equal(controller.armControl(), false)
  assert.equal(controller.state.controlArmed, false)

  // Let pending teardown disconnect complete
  if (typeof resolvePendingDisconnect === 'function') {
    const fn = resolvePendingDisconnect
    resolvePendingDisconnect = 'immediate'
    fn()
  } else {
    resolvePendingDisconnect = 'immediate'
  }
  await controller.waitForTeardown()
  assert.equal(controller.state.teardownInProgress, false)

  // Another late status after teardown completed must still be rejected while no 2027 position/manual connect exists
  backendRevision += 1
  controller.reconcileStatus({
    revision: backendRevision,
    status: 'connected',
    connected: true,
    reconnectAttempt: 0,
    clientId: '1'
  })
  assert.equal(controller.state.connected, false)
  assert.equal(connectionStore.connected, false)
  assert.equal(activeRuleRunners.length, 1)

  // 5. User selects a 2027 position (蓝方 3 号步兵, ID 103) and manually connects -> establishes 2027 session
  manager.selectOperatorPosition('blue', 'infantry-3')
  await controller.waitForTeardown()
  const manualConnect2027 = await controller.connect({ host: '127.0.0.1', port: 3333 })
  assert.equal(manualConnect2027.success, true)
  assert.equal(controller.state.status, 'connected')
  assert.equal(connectionStore.connected, true)
  assert.equal(connectionStore.activeClientId, '103')
  assert.equal(connectionStore.perspectiveTeam, 'blue')
  assert.equal(activeRuleRunners.length, 2)
  assert.equal(activeRuleRunners[1].active, true)
  assert.equal(connectCalls[1].topics.length, 23) // RMUC 2027 topics
  assert.equal(controller.state.controlArmed, false) // Still requires manual arming after reconnect
})

test('regression: switching operator position while connect request has not returned cancels in-flight connect and pauses new connect until old exits', async () => {
  const {
    createPinia,
    setActivePinia,
    createCompetitionRuleManager,
    createMqttSessionController,
    useRobotStore,
    useMatchStore,
    useCustomDataStore,
    useConnectionStore
  } = await loadTestBundle()
  setActivePinia(createPinia())

  const manager = createCompetitionRuleManager({ storage: createMemoryStorage() })
  const robotStore = useRobotStore()
  const matchStore = useMatchStore()
  const customStore = useCustomDataStore()
  const connectionStore = useConnectionStore()

  let backendRevision = 0
  let currentBackendStatus = {
    revision: 0,
    status: 'disconnected',
    connected: false,
    reconnectAttempt: 0,
    clientId: null
  }
  let resolveInFlightConnect = null
  let resolveTeardownDisconnect = null
  const activeRuleRunners = []

  const controller = createMqttSessionController({
    ruleManager: manager,
    transport: {
      async connect(config) {
        if (resolveInFlightConnect !== 'immediate') {
          await new Promise(resolve => {
            resolveInFlightConnect = resolve
          })
        }
        backendRevision += 1
        currentBackendStatus = {
          revision: backendRevision,
          status: 'connected',
          connected: true,
          reconnectAttempt: 0,
          clientId: config.clientId
        }
        return { success: true }
      },
      async disconnect() {
        if (resolveTeardownDisconnect !== 'immediate') {
          await new Promise(resolve => {
            resolveTeardownDisconnect = resolve
          })
        }
        backendRevision += 1
        currentBackendStatus = {
          revision: backendRevision,
          status: 'disconnected',
          connected: false,
          reconnectAttempt: 0,
          clientId: null
        }
        return { success: true }
      },
      async getStatus() {
        return { ...currentBackendStatus }
      }
    },
    startRule: async rule => {
      const entry = { rule, active: true }
      activeRuleRunners.push(entry)
      return () => {
        entry.active = false
      }
    },
    invalidateSessionData: () => {
      robotStore.clearSession()
      matchStore.reset()
      customStore.clear()
      connectionStore.resetSession()
    },
    onSessionTeamChange: team => {
      connectionStore.perspectiveTeam = team
    },
    onConnectionStateChange: snap => {
      connectionStore.connected = snap.connected
      connectionStore.activeClientId = snap.connected ? snap.activeClientId : null
    }
  })

  // 1. Select RMUC 2027 红方 3 号步兵 (ID 3) and start connecting (request does not return yet)
  manager.selectOperatorPosition('red', 'infantry-3')
  const inFlightConnectPromise = controller.connect({ host: '127.0.0.1', port: 3333 })
  assert.equal(controller.state.status, 'connecting')

  // 2. While connect request is still in-flight, user switches position to 红方 4 号步兵 (ID 4)
  manager.selectOperatorPosition('red', 'infantry-4')
  assert.equal(controller.state.teardownInProgress, true)
  assert.equal(controller.state.status, 'disconnected')

  // New connect request while old connection is exiting must be paused
  const pausedConnect = await controller.connect({ host: '127.0.0.1', port: 3333 })
  assert.equal(pausedConnect.success, false)
  assert.equal(pausedConnect.reason, 'paused-by-teardown')

  // 3. Now the old in-flight connect request for ID 3 returns and emits connected status
  if (typeof resolveTeardownDisconnect === 'function') {
    const fn = resolveTeardownDisconnect
    resolveTeardownDisconnect = 'immediate'
    fn()
  } else {
    resolveTeardownDisconnect = 'immediate'
  }
  if (typeof resolveInFlightConnect === 'function') {
    const fn = resolveInFlightConnect
    resolveInFlightConnect = 'immediate'
    fn()
  }
  const inFlightResult = await inFlightConnectPromise
  await controller.waitForTeardown()

  // The stale connect result for ID 3 must NOT restore online state or start any rule listener
  assert.equal(inFlightResult.success, false)
  assert.equal(inFlightResult.reason, 'cancelled-by-switch')
  assert.equal(controller.state.connected, false)
  assert.equal(connectionStore.connected, false)
  assert.equal(connectionStore.activeClientId, null)
  assert.equal(activeRuleRunners.length, 0)
  assert.equal(controller.armControl(), false)

  // 4. Now user manually connects for 红方 4 号步兵 (ID 4)
  const validConnect = await controller.connect({ host: '127.0.0.1', port: 3333 })
  assert.equal(validConnect.success, true)
  assert.equal(connectionStore.connected, true)
  assert.equal(connectionStore.activeClientId, '4')
  assert.equal(activeRuleRunners.length, 1)
  assert.equal(activeRuleRunners[0].active, true)
})

test('regression: both seasons using ID 1 (2026 红方 1 号英雄 vs 2027 红方 1 号重装) strictly isolates old ID 1 session from new season until manual reconnect', async () => {
  const {
    createPinia,
    setActivePinia,
    createCompetitionRuleManager,
    createMqttSessionController,
    useRobotStore,
    useMatchStore,
    useCustomDataStore,
    useConnectionStore
  } = await loadTestBundle()
  setActivePinia(createPinia())

  const manager = createCompetitionRuleManager({ storage: createMemoryStorage() })
  const robotStore = useRobotStore()
  const matchStore = useMatchStore()
  const customStore = useCustomDataStore()
  const connectionStore = useConnectionStore()

  let backendRevision = 0
  let currentBackendStatus = {
    revision: 0,
    status: 'disconnected',
    connected: false,
    reconnectAttempt: 0,
    clientId: null
  }
  const activeRuleRunners = []

  const controller = createMqttSessionController({
    ruleManager: manager,
    transport: {
      async connect(config) {
        backendRevision += 1
        currentBackendStatus = {
          revision: backendRevision,
          status: 'connected',
          connected: true,
          reconnectAttempt: 0,
          clientId: config.clientId
        }
        return { success: true }
      },
      async disconnect() {
        backendRevision += 1
        currentBackendStatus = {
          revision: backendRevision,
          status: 'disconnected',
          connected: false,
          reconnectAttempt: 0,
          clientId: null
        }
        return { success: true }
      },
      async getStatus() {
        return { ...currentBackendStatus }
      }
    },
    startRule: async rule => {
      const entry = { rule, active: true }
      activeRuleRunners.push(entry)
      return () => {
        entry.active = false
      }
    },
    invalidateSessionData: () => {
      robotStore.clearSession()
      matchStore.reset()
      customStore.clear()
      connectionStore.resetSession()
    },
    onSessionTeamChange: team => {
      connectionStore.perspectiveTeam = team
    },
    onConnectionStateChange: snap => {
      connectionStore.connected = snap.connected
      connectionStore.activeClientId = snap.connected ? snap.activeClientId : null
    }
  })

  // 1. Pre-save RMUC 2027 红方 1 号重装 (ID 1) and RMUC 2026 红方 1 号英雄 (ID 1)
  manager.selectOperatorPosition('red', 'heavy-1') // RMUC 2027 ID 1
  assert.equal(manager.activeOperatorPosition.value?.clientId, '1')
  assert.equal(manager.activeOperatorPosition.value?.displayLabel, '红方 1 号重装')

  manager.selectCompetitionRule('rm2026')
  manager.selectOperatorPosition('red', 'hero-1') // RMUC 2026 ID 1
  assert.equal(manager.activeOperatorPosition.value?.clientId, '1')
  assert.equal(manager.activeOperatorPosition.value?.displayLabel, '红方 1 号英雄')

  // 2. Connect under RMUC 2026 红方 1 号英雄 (ID 1)
  const connect2026 = await controller.connect({ host: '127.0.0.1', port: 3333 })
  assert.equal(connect2026.success, true)
  assert.equal(connectionStore.connected, true)
  assert.equal(connectionStore.activeClientId, '1')
  assert.equal(activeRuleRunners.length, 1)
  const runner2026 = activeRuleRunners[0]

  // Verify 2026 runner decodes field 11 of RobotModuleStatus as laserDetectionModule
  const moduleBytes = encode(root2026, 'RobotModuleStatus', {
    powerManager: 1,
    laserDetectionModule: 1
  })
  for (const update of runner2026.rule.handle({ topic: 'RobotModuleStatus', payload: moduleBytes })) {
    robotStore.applyUpdate(update)
  }
  assert.equal(robotStore.getRobot(1)?.modules.laserDetectionModule, 'online')
  assert.equal(robotStore.getRobot(1)?.modules.modular42mm, undefined)

  // 3. Switch to RMUC 2027 (which ALSO has remembered position 红方 1 号重装 with clientId = '1'!)
  manager.selectCompetitionRule('rm2027')
  assert.equal(manager.activeOperatorPosition.value?.displayLabel, '红方 1 号重装')
  assert.equal(manager.activeOperatorPosition.value?.clientId, '1')

  // Even though both seasons use ID 1, the old 2026 ID 1 session must be torn down and cleared
  assert.equal(runner2026.active, false)
  assert.equal(connectionStore.connected, false)
  assert.equal(connectionStore.activeClientId, null)
  assert.deepEqual(Object.keys(robotStore.robots), [])

  // Simulate late connected status with clientId = '1' and late message from the old 2026 session before manual reconnect
  backendRevision += 1
  const late2026Id1Revision = backendRevision
  controller.reconcileStatus({
    revision: late2026Id1Revision,
    status: 'connected',
    connected: true,
    reconnectAttempt: 0,
    clientId: '1'
  })
  assert.equal(connectionStore.connected, false)
  assert.equal(activeRuleRunners.length, 1) // 2027 rule listener NOT started!
  assert.deepEqual(runner2026.rule.handle({ topic: 'RobotModuleStatus', payload: moduleBytes }), [])
  assert.equal(controller.armControl(), false)

  await controller.waitForTeardown()

  // 4. User manually connects under RMUC 2027 红方 1 号重装 (ID 1)
  const connect2027 = await controller.connect({ host: '127.0.0.1', port: 3333 })
  assert.equal(connect2027.success, true)
  assert.equal(connectionStore.connected, true)
  assert.equal(connectionStore.activeClientId, '1')
  assert.equal(activeRuleRunners.length, 2)
  const runner2027 = activeRuleRunners[1]
  assert.equal(runner2027.active, true)

  // Verify 2027 runner decodes the exact same RobotModuleStatus bytes as modular42mm (not laserDetectionModule)
  for (const update of runner2027.rule.handle({ topic: 'RobotModuleStatus', payload: moduleBytes })) {
    robotStore.applyUpdate(update)
  }
  assert.equal(robotStore.getRobot(1)?.modules.modular42mm, 'online')
  assert.equal(robotStore.getRobot(1)?.modules.laserDetectionModule, undefined)
})

test('regression: old connect hangs -> switch season -> first disconnect completes -> manual new connect succeeds -> old connect returns late without disconnecting new session', async () => {
  const {
    createPinia,
    setActivePinia,
    createCompetitionRuleManager,
    createMqttSessionController,
    useRobotStore,
    useMatchStore,
    useCustomDataStore,
    useConnectionStore
  } = await loadTestBundle()
  setActivePinia(createPinia())

  const manager = createCompetitionRuleManager({ storage: createMemoryStorage() })
  const robotStore = useRobotStore()
  const matchStore = useMatchStore()
  const customStore = useCustomDataStore()
  const connectionStore = useConnectionStore()

  let backendRevision = 0
  let currentBackendStatus = {
    revision: 0,
    sessionId: 1,
    status: 'disconnected',
    connected: false,
    reconnectAttempt: 0,
    clientId: null
  }
  let connectCallCount = 0
  let disconnectCallCount = 0
  let resolveOldConnect = null
  let resolveFirstDisconnect = null
  const activeRuleRunners = []

  const controller = createMqttSessionController({
    ruleManager: manager,
    transport: {
      async connect(config) {
        connectCallCount += 1
        if (connectCallCount === 1) {
          // 1. Old connect request hangs until after the new connection is established
          return await new Promise(resolve => {
            resolveOldConnect = resolve
          })
        }
        // 4. Second (new) connect request succeeds immediately
        backendRevision += 1
        currentBackendStatus = {
          revision: backendRevision,
          status: 'connected',
          sessionId: 2,
          connected: true,
          reconnectAttempt: 0,
          clientId: config.clientId
        }
        return { success: true }
      },
      async disconnect() {
        disconnectCallCount += 1
        if (disconnectCallCount === 1 && resolveFirstDisconnect !== 'immediate') {
          await new Promise(resolve => {
            resolveFirstDisconnect = resolve
          })
        }
        backendRevision += 1
        currentBackendStatus = {
          revision: backendRevision,
          status: 'disconnected',
          sessionId: 1,
          connected: false,
          reconnectAttempt: 0,
          clientId: null
        }
        return { success: true }
      },
      async getStatus() {
        return { ...currentBackendStatus }
      }
    },
    startRule: async rule => {
      const entry = { rule, active: true }
      activeRuleRunners.push(entry)
      return () => {
        entry.active = false
      }
    },
    invalidateSessionData: () => {
      robotStore.clearSession()
      matchStore.reset()
      customStore.clear()
      connectionStore.resetSession()
    },
    onSessionTeamChange: team => {
      connectionStore.perspectiveTeam = team
    },
    onConnectionStateChange: snap => {
      connectionStore.connected = snap.connected
      connectionStore.activeClientId = snap.connected ? snap.activeClientId : null
      if (!snap.connected) connectionStore.perspectiveTeam = null
    }
  })

  // Step 1: Old connect request (RMUC 2026 红方 1 号英雄, ID 1) hangs
  manager.selectCompetitionRule('rm2026')
  manager.selectOperatorPosition('red', 'hero-1')
  const pendingOldConnect = controller.connect({ host: '127.0.0.1', port: 3333 })
  assert.equal(connectCallCount, 1)
  assert.equal(controller.state.status, 'connecting')

  // Step 2: Switch season to RMUC 2027 while old connect is still hanging
  manager.selectCompetitionRule('rm2027')
  assert.equal(disconnectCallCount, 1)
  assert.equal(controller.state.teardownInProgress, true)
  assert.equal(controller.state.status, 'disconnected')

  // Step 3: First disconnect completes (while old connect is still hanging)
  if (typeof resolveFirstDisconnect === 'function') {
    const fn = resolveFirstDisconnect
    resolveFirstDisconnect = 'immediate'
    fn()
  }
  await controller.waitForTeardown()
  assert.equal(controller.state.teardownInProgress, false)
  assert.equal(controller.state.status, 'disconnected')

  // Step 4: User selects RMUC 2027 operator position (红方 1 号重装, ID 1) and manually establishes new connection
  manager.selectOperatorPosition('red', 'heavy-1')
  await controller.waitForTeardown()
  const newConnectResult = await controller.connect({ host: '127.0.0.1', port: 3333 })
  assert.equal(newConnectResult.success, true)
  assert.equal(connectCallCount, 2)
  assert.equal(controller.state.status, 'connected')
  assert.equal(controller.state.connected, true)
  assert.equal(connectionStore.connected, true)
  assert.equal(connectionStore.activeClientId, '1')
  assert.equal(activeRuleRunners.length, 1)
  assert.equal(activeRuleRunners[0].active, true)
  assert.equal(controller.armControl(), true)
  assert.equal(controller.state.controlArmed, true)

  // A queued event from the previous session must not be accepted even with
  // the same robot ID and a revision higher than the latest accepted event.
  controller.reconcileStatus({
    revision: backendRevision + 10,
    sessionId: 1,
    status: 'error',
    connected: false,
    clientId: null
  })
  assert.equal(controller.state.connected, true)
  assert.equal(controller.state.controlArmed, true)
  assert.equal(controller.state.connectionStamp.sessionId, 2)

  // Step 5: Old connect request finally returns late!
  resolveOldConnect({ success: true })
  const oldConnectResult = await pendingOldConnect
  assert.equal(oldConnectResult.success, false)
  assert.equal(oldConnectResult.reason, 'cancelled-by-switch')

  // Also simulate a late/out-of-order status event from before the new session
  controller.reconcileStatus({
    revision: 1,
    status: 'connected',
    connected: true,
    reconnectAttempt: 0,
    clientId: '1'
  })

  // Verify the late return of the old connect request did NOT disconnect or disturb the new connection!
  assert.equal(disconnectCallCount, 1) // No second disconnect was called against the new session!
  assert.equal(controller.state.teardownInProgress, false)
  assert.equal(controller.state.status, 'connected')
  assert.equal(controller.state.connected, true)
  assert.equal(connectionStore.connected, true)
  assert.equal(connectionStore.activeClientId, '1')
  assert.equal(controller.state.controlArmed, true)
  assert.equal(activeRuleRunners.length, 1)
  assert.equal(activeRuleRunners[0].active, true)

  // Confirm the active runner is genuinely the RMUC 2027 runner
  const moduleBytes = encode(root2027, 'RobotModuleStatus', {
    powerManager: 1,
    modular_42mm: 1
  })
  for (const update of activeRuleRunners[0].rule.handle({
    topic: 'RobotModuleStatus',
    payload: moduleBytes
  })) {
    robotStore.applyUpdate(update)
  }
  assert.equal(robotStore.getRobot(1)?.modules.modular42mm, 'online')
  assert.equal(robotStore.getRobot(1)?.modules.laserDetectionModule, undefined)
})
