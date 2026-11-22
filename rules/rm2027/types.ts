export interface Rm2027RobotDynamicStatus {
  currentHealth?: number
  currentHeat?: number
  lastProjectileFireRate?: number
  reserved?: number
  currentBufferEnergy?: number
  currentExperience?: number
  experienceForUpgrade?: number
  totalProjectilesFired?: number
  remainingAmmo?: number
  isOutOfCombat?: boolean
  outOfCombatCountdown?: number
  canRemoteHeal?: boolean
  canRemoteAmmo?: boolean
}

export interface Rm2027RobotStaticStatus {
  connectionState?: number
  fieldState?: number
  aliveState?: number
  robotId?: number
  robotType?: number
  performanceSystemShooter?: number
  performanceSystemChassis?: number
  level?: number
  maxHealth?: number
  maxHeat?: number
  heatCooldownRate?: number
  maxPower?: number
  maxBufferEnergy?: number
  maxChassisEnergy?: number
}

export interface Rm2027RobotPosition {
  x?: number
  y?: number
  z?: number
  yaw?: number
  robotId?: number
}

export interface Rm2027RobotModuleStatus {
  powerManager?: number
  rfid?: number
  lightStrip?: number
  smallShooter?: number
  bigShooter?: number
  uwb?: number
  armor?: number
  videoTransmission?: number
  capacitor?: number
  mainController?: number
  modular_42mm?: number
  modular42mm?: number
}

export interface Rm2027GlobalUnitStatus {
  robotHealth?: number[]
}
