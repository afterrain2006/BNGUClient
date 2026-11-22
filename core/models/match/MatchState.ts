export type Team = 'red' | 'blue'
export type MatchStage = 'not-started' | 'preparation' | 'self-check' | 'countdown' | 'fighting' | 'settlement' | 'unknown'
export type BaseState = 'invincible' | 'armor-closed' | 'armor-open' | 'unknown'
export type OutpostState = 'invincible' | 'rotating' | 'stopped' | 'destroyed' | 'rebuildable' | 'rebuilding' | 'unknown'
export type ZoneControlState = 'red-full' | 'red-temporary' | 'blue-temporary' | 'blue-full' | 'unknown'
export type MatchWinner = 'none' | 'draw' | 'red' | 'blue' | 'unknown'
export type MatchEndReason = 'none' | 'base-destroyed' | 'control-full' | 'time-up' | 'control-degree' | 'total-damage' | 'remaining-health' | 'draw' | 'aborted' | 'referee' | 'unknown'
export type SpecialMechanismKind =
  | 'red-fortress-occupied'
  | 'blue-fortress-occupied'
  | 'red-outpost-zone-activating'
  | 'blue-outpost-zone-activating'
  | 'red-base-zone-activating'
  | 'blue-base-zone-activating'
  | 'unknown'

export interface MatchStatus {
  currentRound?: number
  totalRounds?: number
  redScore?: number
  blueScore?: number
  stage?: MatchStage
  countdownSeconds?: number
  elapsedSeconds?: number
  paused?: boolean
  winner?: MatchWinner
  endReason?: MatchEndReason
}

export interface TeamState {
  baseHealth?: number
  baseState?: BaseState
  baseShield?: number
  baseZoneControl?: ZoneControlState
  outpostHealth?: number
  outpostState?: OutpostState
  outpostZoneControl?: ZoneControlState
  totalDamage?: number
  controlDegree?: number
  remainingEconomy?: number
  totalEconomyObtained?: string
  techLevel?: number
  encryptionLevel?: number
  projectileAllowances?: number[]
}

export interface MatchEvent {
  kind: string
  parameters: string
}

export interface MatchState {
  status: MatchStatus
  teams: Record<Team, TeamState>
  mechanisms: { kind: SpecialMechanismKind; remainingSeconds: number }[]
  events: MatchEvent[]
  rune: { state?: 'inactive' | 'activating' | 'active' | 'unknown'; activatedArms?: number; averageRings?: number }
  radar: { robotId: number; x?: number; y?: number; highlighted?: boolean; positioningOffline?: boolean }[]
  updatedAt: number
}
