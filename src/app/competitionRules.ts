import { computed, reactive } from 'vue'
import type { Team } from '@core/models/match/MatchState'
import type { MqttControlRule, MqttRule } from '@core/rules/types'
import {
  DEFAULT_MQTT_CONFIG as RM2026_DEFAULT_MQTT_CONFIG,
  RM2026_OPERATOR_ROLE_SLOTS,
  RM2026_VIEWABLE_ROBOTS,
  RULE_ID as RM2026_RULE_ID,
  RULE_LABEL as RM2026_RULE_LABEL,
  createRm2026ControlRule,
  createRm2026Rule,
  encodeRm2026Command,
  isRm2026CommandEnabled,
  parseRm2026ClientId,
  parseRm2026Identity
} from '@rules/rm2026'
import {
  DEFAULT_MQTT_CONFIG as RM2027_DEFAULT_MQTT_CONFIG,
  RM2027_OPERATOR_ROLE_SLOTS,
  RM2027_VIEWABLE_ROBOTS,
  RULE_ID as RM2027_RULE_ID,
  RULE_LABEL as RM2027_RULE_LABEL,
  createRm2027ControlRule,
  createRm2027Rule,
  encodeRm2027Command,
  isRm2027CommandEnabled,
  parseRm2027ClientId,
  parseRm2027Identity
} from '@rules/rm2027'

export type CompetitionRuleId = typeof RM2026_RULE_ID | typeof RM2027_RULE_ID

export const DEFAULT_COMPETITION_RULE_ID: CompetitionRuleId = 'rm2027'
export const COMPETITION_RULE_STORAGE_KEY = 'bnguclient.competitionRule.v1'
export const OPERATOR_POSITIONS_STORAGE_KEY = 'bnguclient.operatorPositions.v1'

export interface OperatorRoleSlot {
  roleKey: string
  roleLabel: string
  robotType: string
  redRobotId: number | null
  blueRobotId: number | null
  connectable: boolean
  pendingVerification?: boolean
  pendingReason?: string
}

export interface ViewableRobotEntry {
  name: string
  id: number
  type: string
  team: Team
  roleLabel: string
}

export interface OperatorPositionRecord {
  ruleId: CompetitionRuleId
  team: Team
  roleKey: string
  roleLabel: string
  robotType: string
  robotId: number
  clientId: string
  displayLabel: string
}

export interface CompetitionRuleDescriptor {
  id: CompetitionRuleId
  label: string
  defaultMqttConfig: {
    brokerUrl: string
    port: number
    clientId: string
    username: string
    password: string
    topics: string[]
  }
  operatorRoleSlots: readonly OperatorRoleSlot[]
  viewableRobots: readonly ViewableRobotEntry[]
  parseClientId: (clientId: string) => number | null
  parseIdentity: (clientId: string) => { robotId: number; team: Team } | null
  createRule: (options: { selfRobotId: number }) => MqttRule
  createControlRule: () => MqttControlRule
  encodeCommand: (messageType: string, payload: unknown) => Promise<Uint8Array>
  isCommandEnabled: (messageType: string) => boolean
}

export const COMPETITION_RULES: Record<CompetitionRuleId, CompetitionRuleDescriptor> = {
  rm2027: {
    id: RM2027_RULE_ID,
    label: RM2027_RULE_LABEL,
    defaultMqttConfig: RM2027_DEFAULT_MQTT_CONFIG,
    operatorRoleSlots: RM2027_OPERATOR_ROLE_SLOTS,
    viewableRobots: RM2027_VIEWABLE_ROBOTS,
    parseClientId: parseRm2027ClientId,
    parseIdentity: parseRm2027Identity,
    createRule: createRm2027Rule,
    createControlRule: createRm2027ControlRule,
    encodeCommand: encodeRm2027Command,
    isCommandEnabled: isRm2027CommandEnabled
  },
  rm2026: {
    id: RM2026_RULE_ID,
    label: RM2026_RULE_LABEL,
    defaultMqttConfig: RM2026_DEFAULT_MQTT_CONFIG,
    operatorRoleSlots: RM2026_OPERATOR_ROLE_SLOTS,
    viewableRobots: RM2026_VIEWABLE_ROBOTS,
    parseClientId: parseRm2026ClientId,
    parseIdentity: parseRm2026Identity,
    createRule: createRm2026Rule,
    createControlRule: createRm2026ControlRule,
    encodeCommand: encodeRm2026Command,
    isCommandEnabled: isRm2026CommandEnabled
  }
}

export const COMPETITION_RULE_LIST: readonly CompetitionRuleDescriptor[] = [
  COMPETITION_RULES.rm2027,
  COMPETITION_RULES.rm2026
]

export function isValidCompetitionRuleId(value: unknown): value is CompetitionRuleId {
  return value === 'rm2026' || value === 'rm2027'
}

export function getTeamLabel(team: Team): string {
  return team === 'red' ? '红方' : '蓝方'
}

export function buildOperatorPositionRecord(
  ruleId: CompetitionRuleId,
  team: Team,
  roleKey: string
): OperatorPositionRecord | null {
  if (!isValidCompetitionRuleId(ruleId)) return null
  if (team !== 'red' && team !== 'blue') return null

  const rule = COMPETITION_RULES[ruleId]
  const slot = rule.operatorRoleSlots.find(item => item.roleKey === roleKey)
  if (!slot || !slot.connectable) return null

  const robotId = team === 'red' ? slot.redRobotId : slot.blueRobotId
  if (robotId === null || rule.parseClientId(String(robotId)) !== robotId) return null

  return {
    ruleId,
    team,
    roleKey: slot.roleKey,
    roleLabel: slot.roleLabel,
    robotType: slot.robotType,
    robotId,
    clientId: String(robotId),
    displayLabel: `${getTeamLabel(team)} ${slot.roleLabel}`
  }
}

/**
 * 严格按指定规则校验已保存的操控位置。
 * 升级后或跨规则的数据（例如 2026 红方 1 号英雄）若 ruleId、roleKey、roleLabel 或 robotId 不匹配当前规则，
 * 一律判为无效并返回 null，绝不自动映射成新规则同编号的不同兵种（如 2027 红方 1 号重装）。
 */
export function validateOperatorPositionForRule(
  ruleId: CompetitionRuleId,
  candidate: unknown
): OperatorPositionRecord | null {
  if (!isValidCompetitionRuleId(ruleId)) return null
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null

  const raw = candidate as Record<string, unknown>
  if (raw.ruleId !== ruleId) return null
  if (raw.team !== 'red' && raw.team !== 'blue') return null
  if (typeof raw.roleKey !== 'string' || !raw.roleKey) return null

  const built = buildOperatorPositionRecord(ruleId, raw.team, raw.roleKey)
  if (!built) return null

  if (raw.roleLabel !== undefined && raw.roleLabel !== built.roleLabel) {
    return null
  }
  if (raw.robotType !== undefined && raw.robotType !== built.robotType) {
    return null
  }
  if (raw.robotId !== undefined && Number(raw.robotId) !== built.robotId) {
    return null
  }
  if (raw.clientId !== undefined && String(raw.clientId) !== built.clientId) {
    return null
  }

  return built
}

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage
    }
  } catch {
    // Ignore storage access errors in restricted environments
  }
  return null
}

export interface RuleOrPositionSwitchEvent {
  reason: 'rule-change' | 'position-change' | 'position-clear'
  previousRuleId: CompetitionRuleId
  nextRuleId: CompetitionRuleId
  previousPosition: OperatorPositionRecord | null
  nextPosition: OperatorPositionRecord | null
  sessionEpoch: number
}

export type RuleOrPositionSwitchListener = (event: RuleOrPositionSwitchEvent) => void

export function createCompetitionRuleManager(options: { storage?: StorageLike | null } = {}) {
  const getStorage = (): StorageLike | null =>
    options.storage !== undefined ? options.storage : getDefaultStorage()

  const readPersistedRuleId = (): CompetitionRuleId => {
    const storage = getStorage()
    if (!storage) return DEFAULT_COMPETITION_RULE_ID
    try {
      const raw = storage.getItem(COMPETITION_RULE_STORAGE_KEY)
      if (!raw) return DEFAULT_COMPETITION_RULE_ID
      let parsed: unknown = raw
      if (raw.startsWith('{') || raw.startsWith('"')) {
        try {
          parsed = JSON.parse(raw)
        } catch {
          parsed = raw
        }
      }
      if (parsed && typeof parsed === 'object' && 'ruleId' in parsed) {
        parsed = (parsed as { ruleId: unknown }).ruleId
      }
      return isValidCompetitionRuleId(parsed) ? parsed : DEFAULT_COMPETITION_RULE_ID
    } catch {
      return DEFAULT_COMPETITION_RULE_ID
    }
  }

  const readPersistedPositions = (): Record<CompetitionRuleId, OperatorPositionRecord | null> => {
    const empty: Record<CompetitionRuleId, OperatorPositionRecord | null> = {
      rm2026: null,
      rm2027: null
    }
    const storage = getStorage()
    if (!storage) return empty
    try {
      const raw = storage.getItem(OPERATOR_POSITIONS_STORAGE_KEY)
      if (!raw) return empty
      const parsed = JSON.parse(raw) as Record<string, unknown>
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty
      return {
        rm2026: validateOperatorPositionForRule('rm2026', parsed.rm2026),
        rm2027: validateOperatorPositionForRule('rm2027', parsed.rm2027)
      }
    } catch {
      return empty
    }
  }

  const state = reactive<{
    activeRuleId: CompetitionRuleId
    positionsByRule: Record<CompetitionRuleId, OperatorPositionRecord | null>
    draftTeamByRule: Record<CompetitionRuleId, Team>
    sessionEpoch: number
  }>({
    activeRuleId: DEFAULT_COMPETITION_RULE_ID,
    positionsByRule: {
      rm2026: null,
      rm2027: null
    },
    draftTeamByRule: {
      rm2026: 'red',
      rm2027: 'red'
    },
    sessionEpoch: 1
  })

  const listeners = new Set<RuleOrPositionSwitchListener>()

  const persistRuleId = (ruleId: CompetitionRuleId) => {
    const storage = getStorage()
    if (!storage) return
    try {
      storage.setItem(COMPETITION_RULE_STORAGE_KEY, JSON.stringify({ ruleId }))
    } catch {
      // Ignore quota or storage errors
    }
  }

  const persistPositions = () => {
    const storage = getStorage()
    if (!storage) return
    try {
      storage.setItem(
        OPERATOR_POSITIONS_STORAGE_KEY,
        JSON.stringify({
          rm2026: state.positionsByRule.rm2026,
          rm2027: state.positionsByRule.rm2027
        })
      )
    } catch {
      // Ignore quota or storage errors
    }
  }

  const reloadFromStorage = () => {
    state.activeRuleId = readPersistedRuleId()
    const loadedPositions = readPersistedPositions()
    state.positionsByRule.rm2026 = loadedPositions.rm2026
    state.positionsByRule.rm2027 = loadedPositions.rm2027
    if (loadedPositions.rm2026) {
      state.draftTeamByRule.rm2026 = loadedPositions.rm2026.team
    }
    if (loadedPositions.rm2027) {
      state.draftTeamByRule.rm2027 = loadedPositions.rm2027.team
    }
  }

  reloadFromStorage()

  const activeRule = computed<CompetitionRuleDescriptor>(() => COMPETITION_RULES[state.activeRuleId])
  const activeOperatorPosition = computed<OperatorPositionRecord | null>(
    () => state.positionsByRule[state.activeRuleId]
  )
  const activeDraftTeam = computed<Team>(() => state.draftTeamByRule[state.activeRuleId])

  const emitSwitch = (event: RuleOrPositionSwitchEvent) => {
    for (const listener of listeners) {
      listener(event)
    }
  }

  const selectCompetitionRule = (nextRuleId: CompetitionRuleId): boolean => {
    if (!isValidCompetitionRuleId(nextRuleId)) {
      throw new Error(`Unsupported competition rule: ${String(nextRuleId)}`)
    }
    const previousRuleId = state.activeRuleId
    const previousPosition = state.positionsByRule[previousRuleId]
    // Re-validate remembered position for the target rule
    const validatedTargetPosition = validateOperatorPositionForRule(
      nextRuleId,
      state.positionsByRule[nextRuleId]
    )
    state.positionsByRule[nextRuleId] = validatedTargetPosition
    if (validatedTargetPosition) {
      state.draftTeamByRule[nextRuleId] = validatedTargetPosition.team
    }

    persistRuleId(nextRuleId)
    persistPositions()

    if (previousRuleId === nextRuleId) {
      return false
    }

    state.activeRuleId = nextRuleId
    state.sessionEpoch += 1

    emitSwitch({
      reason: 'rule-change',
      previousRuleId,
      nextRuleId,
      previousPosition,
      nextPosition: validatedTargetPosition,
      sessionEpoch: state.sessionEpoch
    })
    return true
  }

  const setDraftTeam = (team: Team, ruleId: CompetitionRuleId = state.activeRuleId) => {
    if (team !== 'red' && team !== 'blue') return
    state.draftTeamByRule[ruleId] = team
  }

  const selectOperatorPosition = (
    team: Team,
    roleKey: string,
    ruleId: CompetitionRuleId = state.activeRuleId
  ): OperatorPositionRecord => {
    const nextPosition = buildOperatorPositionRecord(ruleId, team, roleKey)
    if (!nextPosition) {
      const rule = COMPETITION_RULES[ruleId]
      const slot = rule?.operatorRoleSlots.find(item => item.roleKey === roleKey)
      if (slot && !slot.connectable) {
        throw new Error(slot.pendingReason ?? `${slot.roleLabel} 暂不可连接`)
      }
      throw new Error(`当前规则（${rule?.label ?? ruleId}）不支持该操控位置`)
    }

    const previousPosition = state.positionsByRule[ruleId]
    state.draftTeamByRule[ruleId] = team
    state.positionsByRule[ruleId] = nextPosition
    persistPositions()

    const changed =
      !previousPosition ||
      previousPosition.team !== nextPosition.team ||
      previousPosition.roleKey !== nextPosition.roleKey ||
      previousPosition.robotId !== nextPosition.robotId

    if (changed && ruleId === state.activeRuleId) {
      state.sessionEpoch += 1
      emitSwitch({
        reason: 'position-change',
        previousRuleId: state.activeRuleId,
        nextRuleId: state.activeRuleId,
        previousPosition,
        nextPosition,
        sessionEpoch: state.sessionEpoch
      })
    }

    return nextPosition
  }

  const clearOperatorPosition = (ruleId: CompetitionRuleId = state.activeRuleId) => {
    const previousPosition = state.positionsByRule[ruleId]
    state.positionsByRule[ruleId] = null
    persistPositions()

    if (previousPosition && ruleId === state.activeRuleId) {
      state.sessionEpoch += 1
      emitSwitch({
        reason: 'position-clear',
        previousRuleId: state.activeRuleId,
        nextRuleId: state.activeRuleId,
        previousPosition,
        nextPosition: null,
        sessionEpoch: state.sessionEpoch
      })
    }
  }

  const onRuleOrPositionSwitch = (listener: RuleOrPositionSwitchListener): (() => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  const encodeActiveRuleCommand = (messageType: string, payload: unknown): Promise<Uint8Array> => {
    return COMPETITION_RULES[state.activeRuleId].encodeCommand(messageType, payload)
  }

  const isActiveRuleCommandEnabled = (messageType: string): boolean => {
    return COMPETITION_RULES[state.activeRuleId].isCommandEnabled(messageType)
  }

  return {
    state,
    activeRule,
    activeOperatorPosition,
    activeDraftTeam,
    reloadFromStorage,
    selectCompetitionRule,
    setDraftTeam,
    selectOperatorPosition,
    clearOperatorPosition,
    onRuleOrPositionSwitch,
    encodeActiveRuleCommand,
    isActiveRuleCommandEnabled
  }
}

export const competitionRuleManager = createCompetitionRuleManager()
