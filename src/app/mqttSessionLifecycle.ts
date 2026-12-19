import { reactive } from 'vue'
import type { UnlistenFn } from '@tauri-apps/api/event'
import { getMqttConnectionStamp, mqttAdapter, type MqttConnectionStamp, type MqttStatus } from '@/communication/mqtt/mqttAdapter'
import { resolveMqttEndpoint } from '@/communication/mqtt/mqttEndpoint'
import { startMqttRule } from '@/communication/mqtt/mqttRuleRunner'
import type { MqttRule } from '@core/rules/types'
import type { Team } from '@core/models/match/MatchState'
import {
  competitionRuleManager,
  type CompetitionRuleDescriptor,
  type CompetitionRuleId
} from '@/app/competitionRules'

export type RuleLifecycleDescriptor = Pick<
  CompetitionRuleDescriptor,
  'id' | 'label' | 'parseIdentity' | 'createRule'
>

export type MqttUiStatus =
  | 'disconnected'
  | 'connecting'
  | 'reconnecting'
  | 'connected'
  | 'error'

export type RuleListenerStatus = 'idle' | 'registering' | 'ready' | 'error'

export interface RuleListenerStateSnapshot {
  status: RuleListenerStatus
  error: string
}

export interface MqttConnectionStateSnapshot {
  status: MqttUiStatus
  connected: boolean
  activeClientId: string | null
  reconnectAttempt: number
  ruleListenerStatus: RuleListenerStatus
  ruleListenerError: string
  sessionReady: boolean
}

export interface AuthorizedSessionContext {
  attemptId: number
  sessionEpoch: number
  ruleId: CompetitionRuleId
  roleKey: string
  roleLabel: string
  clientId: string
  robotId: number
  team: Team
  minStatusRevision: number
  minBackendSessionId: number
  backendSessionId?: number
}

// Owns only the Rule runner for one active MQTT connection identity and active competition rule.
export function createRm2026RuleLifecycle(
  startRule: (rule: MqttRule, connection: MqttConnectionStamp | null) => Promise<UnlistenFn>,
  invalidateSessionData: () => void,
  onSessionTeamChange: (team: Team | null) => void = () => {},
  getRuleDescriptor: () => RuleLifecycleDescriptor = () => competitionRuleManager.activeRule.value,
  isStatusAuthorized?: (
    status: MqttStatus,
    ruleDescriptor: RuleLifecycleDescriptor
  ) => { authorized: boolean; sessionKey?: string },
  onListenerStateChange: (snapshot: RuleListenerStateSnapshot) => void = () => {}
): {
  reconcile: (status: MqttStatus) => void
  retry: () => Promise<boolean>
  getListenerState: () => RuleListenerStateSnapshot
  stopSession: () => void
  dispose: () => void
} {
  let stopRule: UnlistenFn | undefined
  let disposed = false
  let generation = 0
  let desiredClientId: string | null = null
  let desiredRuleId: string | null = null
  let desiredSessionKey: string | null = null
  let lastStatusRevision = -1
  let lastAuthorizedStatus: MqttStatus | null = null
  let listenerStatus: RuleListenerStatus = 'idle'
  let listenerError = ''

  function emitListenerState(status: RuleListenerStatus, error = ''): void {
    if (listenerStatus === status && listenerError === error) return
    listenerStatus = status
    listenerError = error
    onListenerStateChange({ status, error })
  }

  function stopCurrentRule(options: { preserveLastStatus?: boolean } = {}): void {
    generation += 1
    stopRule?.()
    stopRule = undefined
    desiredClientId = null
    desiredRuleId = null
    desiredSessionKey = null
    if (!options.preserveLastStatus) {
      lastAuthorizedStatus = null
    }
    emitListenerState('idle', '')
    onSessionTeamChange(null)
    invalidateSessionData()
  }

  function startRuleForStatus(
    status: MqttStatus,
    ruleDescriptor: RuleLifecycleDescriptor,
    nextSessionKey: string,
    clientId: string
  ): Promise<boolean> {
    const logTag = `[${ruleDescriptor.id.toUpperCase()}]`
    stopCurrentRule({ preserveLastStatus: true })
    const identity = ruleDescriptor.parseIdentity(clientId)
    if (identity === null) {
      const errorMsg = `${logTag} active MQTT clientId "${clientId}" is not a supported robot ID for ${ruleDescriptor.label}; Rule not started`
      console.error(errorMsg)
      emitListenerState('error', `当前连接编号 "${clientId}" 不符合 ${ruleDescriptor.label} 规则要求，规则监听未启动`)
      return Promise.resolve(false)
    }

    desiredClientId = clientId
    desiredRuleId = ruleDescriptor.id
    desiredSessionKey = nextSessionKey
    lastAuthorizedStatus = status
    onSessionTeamChange(identity.team)
    emitListenerState('registering', '')
    const currentGeneration = generation
    const rule = ruleDescriptor.createRule({ selfRobotId: identity.robotId })
    return startRule({
      handle(message) {
        return !disposed && currentGeneration === generation ? rule.handle(message) : []
      },
      reset() {
        rule.reset()
      }
    }, getMqttConnectionStamp(status)).then(unlisten => {
      if (disposed || currentGeneration !== generation) {
        unlisten()
        return false
      }
      stopRule = unlisten
      emitListenerState('ready', '')
      console.log(`[startup] ${ruleDescriptor.label} Rule started for active clientId ${clientId}`)
      return true
    }).catch(error => {
      if (currentGeneration !== generation || disposed) return false
      desiredClientId = null
      desiredRuleId = null
      desiredSessionKey = null
      const errorMsg =
        error instanceof Error && error.message
          ? error.message
          : typeof error === 'string' && error.trim().length > 0
            ? error.trim()
            : '规则监听注册失败'
      emitListenerState('error', errorMsg)
      console.warn(`[startup] ${ruleDescriptor.label} Rule listener unavailable: ${errorMsg}`)
      return false
    })
  }

  function reconcile(status: MqttStatus): void {
    if (disposed) return
    const ruleDescriptor = getRuleDescriptor()
    const logTag = `[${ruleDescriptor.id.toUpperCase()}]`
    if (!Number.isSafeInteger(status.revision) || status.revision < 0) {
      console.warn(`${logTag} MQTT status has no valid revision; refusing to infer connection identity`)
      return
    }
    if (status.revision <= lastStatusRevision) return
    lastStatusRevision = status.revision

    if (!status.connected) {
      stopCurrentRule()
      return
    }

    const clientId = status.clientId
    if (!clientId) {
      stopCurrentRule()
      console.warn(`${logTag} connected MQTT status has no active clientId; Rule not started`)
      return
    }

    let nextSessionKey = `${ruleDescriptor.id}:${clientId}`
    if (isStatusAuthorized) {
      const check = isStatusAuthorized(status, ruleDescriptor)
      if (!check.authorized) {
        stopCurrentRule()
        return
      }
      if (check.sessionKey) {
        nextSessionKey = check.sessionKey
      }
    }

    if (
      clientId === desiredClientId &&
      ruleDescriptor.id === desiredRuleId &&
      nextSessionKey === desiredSessionKey &&
      (listenerStatus === 'ready' || listenerStatus === 'registering')
    ) {
      lastAuthorizedStatus = status
      return
    }

    void startRuleForStatus(status, ruleDescriptor, nextSessionKey, clientId)
  }

  function retry(): Promise<boolean> {
    const status = lastAuthorizedStatus
    if (disposed || !status || !status.connected || !status.clientId) {
      return Promise.resolve(false)
    }
    const clientId = status.clientId
    const ruleDescriptor = getRuleDescriptor()
    let nextSessionKey = `${ruleDescriptor.id}:${clientId}`
    if (isStatusAuthorized) {
      const check = isStatusAuthorized(status, ruleDescriptor)
      if (!check.authorized) {
        stopCurrentRule()
        return Promise.resolve(false)
      }
      if (check.sessionKey) {
        nextSessionKey = check.sessionKey
      }
    }
    return startRuleForStatus(status, ruleDescriptor, nextSessionKey, clientId)
  }

  return {
    reconcile,
    retry,
    getListenerState() {
      return { status: listenerStatus, error: listenerError }
    },
    stopSession() {
      if (disposed) return
      stopCurrentRule()
    },
    dispose() {
      if (disposed) return
      disposed = true
      stopCurrentRule()
    }
  }
}

export interface MqttConnectEndpointInput {
  host?: string
  port?: number | string
  brokerUrl?: string
  username?: string
  password?: string
}

export interface MqttTransportLike {
  connect: (config: {
    host: string
    port: number
    clientId: string
    username?: string
    password?: string
    topics: string[]
  }) => Promise<unknown>
  disconnect: () => Promise<unknown>
  getStatus: () => Promise<MqttStatus>
  onStatus?: (handler: (status: MqttStatus) => void) => Promise<UnlistenFn> | UnlistenFn
}

export interface MqttSessionControllerOptions {
  ruleManager?: typeof competitionRuleManager
  transport?: MqttTransportLike
  startRule?: (rule: MqttRule, connection: MqttConnectionStamp | null) => Promise<UnlistenFn>
  invalidateSessionData?: () => void
  onSessionTeamChange?: (team: Team | null) => void
  onConnectionStateChange?: (snapshot: MqttConnectionStateSnapshot) => void
}

function getDefaultTransport(): MqttTransportLike {
  const getWindowMqtt = () =>
    (globalThis as { window?: { api?: { mqtt?: MqttTransportLike } } }).window?.api?.mqtt
  return {
    async connect(config) {
      const winMqtt = getWindowMqtt()
      if (winMqtt?.connect) return await winMqtt.connect(config)
      return await mqttAdapter.connect(config)
    },
    async disconnect() {
      const winMqtt = getWindowMqtt()
      if (winMqtt?.disconnect) return await winMqtt.disconnect()
      return await mqttAdapter.disconnect()
    },
    async getStatus() {
      const winMqtt = getWindowMqtt()
      if (winMqtt?.getStatus) return await winMqtt.getStatus()
      return await mqttAdapter.getStatus()
    },
    async onStatus(handler) {
      const winMqtt = getWindowMqtt()
      if (winMqtt?.onStatus) return await winMqtt.onStatus(handler)
      return await mqttAdapter.onStatus(handler)
    }
  }
}

export function createMqttSessionController(options: MqttSessionControllerOptions = {}) {
  const ruleManager = options.ruleManager ?? competitionRuleManager
  const transport = options.transport ?? getDefaultTransport()
  const startRule = options.startRule ?? startMqttRule
  const invalidateCallbacks = new Set<() => void>()
  const teamChangeCallbacks = new Set<(team: Team | null) => void>()
  const connectionStateCallbacks = new Set<
    (snapshot: MqttConnectionStateSnapshot) => void
  >()
  const releaseControlCallbacks = new Set<() => void>()

  if (options.invalidateSessionData) invalidateCallbacks.add(options.invalidateSessionData)
  if (options.onSessionTeamChange) teamChangeCallbacks.add(options.onSessionTeamChange)
  if (options.onConnectionStateChange) connectionStateCallbacks.add(options.onConnectionStateChange)

  const state = reactive<{
    status: MqttUiStatus
    connected: boolean
    activeClientId: string | null
    reconnectAttempt: number
    ruleListenerStatus: RuleListenerStatus
    ruleListenerError: string
    sessionReady: boolean
    connectionStamp: MqttConnectionStamp | null
    teardownInProgress: boolean
    needsManualReconnect: boolean
    switchNotice: string
    lastError: string
    controlArmed: boolean
  }>({
    status: 'disconnected',
    connected: false,
    activeClientId: null,
    reconnectAttempt: 0,
    ruleListenerStatus: 'idle',
    ruleListenerError: '',
    sessionReady: false,
    connectionStamp: null,
    teardownInProgress: false,
    needsManualReconnect: false,
    switchNotice: '',
    lastError: '',
    controlArmed: false
  })

  let disposed = false
  let attemptSeq = 0
  let latestConnectAttemptId = 0
  let teardownGeneration = 0
  let teardownPromise: Promise<void> | null = null
  let lastSeenBackendRevision = -1
  let lastSeenBackendSessionId = 0
  let teardownFenceRevision = -1
  let backendHasActiveOrPendingSession = false
  let inFlightConnects = 0
  let authorizedSession: AuthorizedSessionContext | null = null

  function emitConnectionState(): void {
    state.sessionReady = state.connected && state.ruleListenerStatus === 'ready'
    const snapshot: MqttConnectionStateSnapshot = {
      status: state.status,
      connected: state.connected,
      activeClientId: state.activeClientId,
      reconnectAttempt: state.reconnectAttempt,
      ruleListenerStatus: state.ruleListenerStatus,
      ruleListenerError: state.ruleListenerError,
      sessionReady: state.sessionReady
    }
    for (const cb of connectionStateCallbacks) {
      cb(snapshot)
    }
  }

  function applyConnectionState(
    status: MqttUiStatus,
    connected: boolean,
    activeClientId: string | null,
    reconnectAttempt = 0,
    connectionStamp: MqttConnectionStamp | null = null
  ): void {
    state.connectionStamp = connectionStamp
    state.status = status
    state.connected = connected
    state.activeClientId = activeClientId
    state.reconnectAttempt = reconnectAttempt
    if (!connected) {
      state.ruleListenerStatus = 'idle'
      state.ruleListenerError = ''
    }
    emitConnectionState()
  }

  function releaseControl(): void {
    state.controlArmed = false
    for (const cb of releaseControlCallbacks) {
      cb()
    }
  }

  function isSessionContextCurrentlyValid(auth: AuthorizedSessionContext | null): auth is AuthorizedSessionContext {
    if (!auth || state.teardownInProgress) return false
    if (auth.sessionEpoch !== ruleManager.state.sessionEpoch) return false
    if (auth.ruleId !== ruleManager.state.activeRuleId) return false
    const currentPos = ruleManager.activeOperatorPosition.value
    if (!currentPos) return false
    if (
      currentPos.ruleId !== auth.ruleId ||
      currentPos.roleKey !== auth.roleKey ||
      currentPos.roleLabel !== auth.roleLabel ||
      currentPos.clientId !== auth.clientId ||
      currentPos.robotId !== auth.robotId
    ) {
      return false
    }
    return true
  }

  const lifecycle = createRm2026RuleLifecycle(
    startRule,
    () => {
      for (const cb of invalidateCallbacks) {
        cb()
      }
    },
    team => {
      for (const cb of teamChangeCallbacks) {
        cb(team)
      }
    },
    () => ruleManager.activeRule.value,
    (status, ruleDescriptor) => {
      const auth = authorizedSession
      if (!isSessionContextCurrentlyValid(auth)) {
        return { authorized: false }
      }
      if (ruleDescriptor.id !== auth.ruleId) {
        return { authorized: false }
      }
      if (status.revision <= auth.minStatusRevision) {
        return { authorized: false }
      }
      if (status.clientId !== auth.clientId) {
        return { authorized: false }
      }
      return {
        authorized: true,
        // A reconnect can reuse the same session ID. Message batches are also
        // scoped to the connection revision, even if the drop event was missed.
        sessionKey: `${auth.attemptId}:${auth.sessionEpoch}:${auth.ruleId}:${auth.roleKey}:${auth.clientId}:${getMqttConnectionStamp(status)?.connectionRevision ?? ''}`
      }
    },
    listenerSnapshot => {
      state.ruleListenerStatus = listenerSnapshot.status
      state.ruleListenerError = listenerSnapshot.error
      if (listenerSnapshot.status !== 'ready' && state.controlArmed) releaseControl()
      emitConnectionState()
    }
  )

  function beginTeardown(
    reason: string,
    forceBackendDisconnect: boolean,
    targetConnectSeq?: number
  ): Promise<void> {
    // 若此清理来自某个旧的 connect 请求，但用户已经发起了新的连接会话，则旧请求的清理不得作用于新会话
    if (
      targetConnectSeq !== undefined &&
      (latestConnectAttemptId !== targetConnectSeq || authorizedSession !== null)
    ) {
      return Promise.resolve()
    }

    const hadActiveOrPending =
      forceBackendDisconnect ||
      authorizedSession !== null ||
      backendHasActiveOrPendingSession ||
      state.connected ||
      state.status === 'connected' ||
      state.status === 'connecting' ||
      state.status === 'reconnecting' ||
      state.teardownInProgress

    // 1. 立即撤销当前授权会话并推进代次与版本栅栏，清空连接凭证后再退出操控
    authorizedSession = null
    attemptSeq += 1
    teardownFenceRevision = Math.max(teardownFenceRevision, lastSeenBackendRevision)

    // 2. 立即停止规则监听并清空旧会话遥测数据与联机状态
    lifecycle.stopSession()
    applyConnectionState('disconnected', false, null, 0)

    // 3. 立即退出操控并释放键鼠捕获
    releaseControl()

    if (!hadActiveOrPending) {
      return Promise.resolve()
    }

    state.needsManualReconnect = true
    state.teardownInProgress = true
    const myTeardownGen = ++teardownGeneration
    const teardownConnectSeq = latestConnectAttemptId
    const previousTeardown = teardownPromise

    const nextTeardown = (async () => {
      if (previousTeardown) {
        try {
          await previousTeardown
        } catch {
          // Ignore previous teardown error
        }
      }
      if (latestConnectAttemptId !== teardownConnectSeq || authorizedSession !== null) {
        return
      }
      try {
        await transport.disconnect()
      } catch (error) {
        console.warn(`[MQTT] Teardown disconnect failed (${reason}):`, error)
      }
      try {
        if (latestConnectAttemptId === teardownConnectSeq && authorizedSession === null) {
          const postStatus = await transport.getStatus()
          if (postStatus && Number.isSafeInteger(postStatus.revision) && postStatus.revision >= 0) {
            lastSeenBackendRevision = Math.max(lastSeenBackendRevision, postStatus.revision)
            teardownFenceRevision = Math.max(teardownFenceRevision, postStatus.revision)
            lastSeenBackendSessionId = Math.max(lastSeenBackendSessionId, postStatus.sessionId ?? 0)
          }
        }
      } catch {
        // Ignore getStatus failure during teardown
      } finally {
        if (myTeardownGen === teardownGeneration) {
          if (latestConnectAttemptId === teardownConnectSeq && authorizedSession === null) {
            backendHasActiveOrPendingSession = false
          }
          state.teardownInProgress = false
          teardownPromise = null
        }
      }
    })()

    teardownPromise = nextTeardown
    return nextTeardown
  }

  const stopRuleSwitchSubscription = ruleManager.onRuleOrPositionSwitch(event => {
    const wasActiveOrPending =
      authorizedSession !== null ||
      backendHasActiveOrPendingSession ||
      state.connected ||
      state.status === 'connected' ||
      state.status === 'connecting' ||
      state.status === 'reconnecting' ||
      state.teardownInProgress

    void beginTeardown(event.reason, wasActiveOrPending)

    if (wasActiveOrPending) {
      const reasonText = event.reason === 'rule-change' ? '比赛规则已切换' : '操控位置已变更'
      state.switchNotice = `${reasonText}：已退出操控、断开旧连接并清除旧会话状态。请确认操控位置后手动点击连接，重连后需手动启用操控。`
    } else if (!event.nextPosition) {
      state.switchNotice = `当前规则（${ruleManager.activeRule.value.label}）尚未选择有效操控位置，请在「机器人」页选择阵营与岗位。`
    } else {
      state.switchNotice = ''
    }
  })

  function reconcileStatus(rawStatus: MqttStatus): void {
    if (disposed || !rawStatus) return
    if (!Number.isSafeInteger(rawStatus.revision) || rawStatus.revision < 0) {
      console.warn('[MQTT] Ignoring status payload without valid revision')
      return
    }
    if (rawStatus.revision <= lastSeenBackendRevision) {
      return
    }
    const auth = authorizedSession
    if (isSessionContextCurrentlyValid(auth)) {
      if (rawStatus.revision <= auth.minStatusRevision) return
      if (rawStatus.sessionId !== undefined && (
        rawStatus.sessionId <= auth.minBackendSessionId ||
        (auth.backendSessionId !== undefined && rawStatus.sessionId !== auth.backendSessionId)
      )) return
      if ((rawStatus.connected || rawStatus.status === 'connected') && rawStatus.clientId !== auth.clientId) return
      auth.backendSessionId ??= rawStatus.sessionId
    }
    lastSeenBackendRevision = Math.max(lastSeenBackendRevision, rawStatus.revision)
    lastSeenBackendSessionId = Math.max(lastSeenBackendSessionId, rawStatus.sessionId ?? 0)

    const rawIsActive =
      Boolean(rawStatus.connected) ||
      rawStatus.status === 'connected' ||
      rawStatus.status === 'connecting' ||
      rawStatus.status === 'reconnecting'

    if (rawIsActive) {
      backendHasActiveOrPendingSession = true
    }

    if (!isSessionContextCurrentlyValid(auth)) {
      teardownFenceRevision = Math.max(teardownFenceRevision, rawStatus.revision)
      lifecycle.stopSession()
      if (state.status !== 'error' || rawIsActive) {
        applyConnectionState('disconnected', false, null, 0)
      }
      releaseControl()
      if (rawIsActive && !state.teardownInProgress) {
        // 旧会话迟到的 connected / connecting / reconnecting 状态：强制终止旧连接，绝不恢复联机或启动新规则
        void beginTeardown('unauthorized-late-status', true, latestConnectAttemptId)
      }
      return
    }

    if (rawStatus.status === 'connected' && rawStatus.connected) {
      state.needsManualReconnect = false
      state.switchNotice = ''
      state.connectionStamp = getMqttConnectionStamp(rawStatus)
      state.status = 'connected'
      state.connected = true
      state.activeClientId = auth.clientId
      state.reconnectAttempt = 0
      lifecycle.reconcile(rawStatus)
      emitConnectionState()
      return
    }

    if (rawStatus.status === 'reconnecting') {
      lifecycle.reconcile({
        ...rawStatus,
        connected: false,
        clientId: null
      })
      applyConnectionState('reconnecting', false, null, rawStatus.reconnectAttempt ?? 1)
      releaseControl()
      return
    }

    if (rawStatus.status === 'connecting') {
      lifecycle.reconcile({
        ...rawStatus,
        connected: false,
        clientId: null
      })
      applyConnectionState('connecting', false, null, 0)
      releaseControl()
      return
    }

    // 'disconnected' or 'error'
    backendHasActiveOrPendingSession = false
    const nextUiStatus: MqttUiStatus = rawStatus.status === 'error' ? 'error' : 'disconnected'
    lifecycle.reconcile({
      ...rawStatus,
      connected: false,
      clientId: null
    })
    applyConnectionState(nextUiStatus, false, null, 0)
    releaseControl()
  }

  async function connect(
    endpoint: MqttConnectEndpointInput = {},
    connectOptions: { auto?: boolean; reason?: string } = {}
  ): Promise<{
    success: boolean
    reason:
      | 'connected'
      | 'paused-by-teardown'
      | 'manual-reconnect-required'
      | 'already-connecting'
      | 'invalid-endpoint'
      | 'invalid-operator-position'
      | 'cancelled-by-switch'
      | 'connect-failed'
      | 'connect-error'
      | 'status-not-connected'
    error?: string
  }> {
    if (disposed) {
      return { success: false, reason: 'connect-failed' }
    }

    // 旧连接退出前暂停新连接请求
    if (state.teardownInProgress || teardownPromise !== null) {
      if (!connectOptions.auto) {
        state.switchNotice = '旧连接正在退出，新连接请求已暂停，请待断开完成后再手动连接。'
      }
      console.log('[MQTT] Connect paused: previous session teardown still in progress')
      return { success: false, reason: 'paused-by-teardown' }
    }

    if (connectOptions.auto && state.needsManualReconnect) {
      console.log('[MQTT] Auto connect skipped: manual reconnect required')
      return { success: false, reason: 'manual-reconnect-required' }
    }

    if (inFlightConnects > 0 && authorizedSession !== null) {
      return { success: false, reason: 'already-connecting' }
    }

    const endpointResult = resolveMqttEndpoint(endpoint)
    if (!endpointResult.ok) {
      state.lastError = endpointResult.error
      if (!connectOptions.auto && !state.connected) {
        applyConnectionState('error', false, null, 0)
      }
      return {
        success: false,
        reason: 'invalid-endpoint',
        error: endpointResult.error
      }
    }

    const rule = ruleManager.activeRule.value
    const position = ruleManager.activeOperatorPosition.value
    if (
      !position ||
      position.ruleId !== rule.id ||
      rule.parseClientId(position.clientId) !== position.robotId
    ) {
      const errorMessage = `请先在「机器人」标签页选择 ${rule.label} 支持的操控位置（先选红/蓝方，再选岗位）`
      if (!connectOptions.auto) {
        applyConnectionState('error', false, null, 0)
        state.switchNotice = errorMessage
      }
      return { success: false, reason: 'invalid-operator-position', error: errorMessage }
    }

    state.lastError = ''

    // 每次连接前确保未启用操控，重连后必须手动启用
    releaseControl()

    const myAttemptId = ++attemptSeq
    const myConnectSeq = ++latestConnectAttemptId
    const myEpoch = ruleManager.state.sessionEpoch
    const minRevision = Math.max(lastSeenBackendRevision, teardownFenceRevision)
    authorizedSession = {
      attemptId: myAttemptId,
      sessionEpoch: myEpoch,
      ruleId: rule.id,
      roleKey: position.roleKey,
      roleLabel: position.roleLabel,
      clientId: position.clientId,
      robotId: position.robotId,
      team: position.team,
      minStatusRevision: minRevision,
      minBackendSessionId: lastSeenBackendSessionId
    }

    backendHasActiveOrPendingSession = true
    inFlightConnects += 1
    applyConnectionState('connecting', false, null, 0)

    const { host, port } = endpointResult
    const topics = [...rule.defaultMqttConfig.topics]

    const isThisAttemptStillValid = (): boolean =>
      !disposed &&
      !state.teardownInProgress &&
      latestConnectAttemptId === myConnectSeq &&
      authorizedSession !== null &&
      authorizedSession.attemptId === myAttemptId &&
      authorizedSession.sessionEpoch === myEpoch &&
      isSessionContextCurrentlyValid(authorizedSession)

    const cleanupStaleAttemptOnly = async (reason: string): Promise<void> => {
      // 仅当没有新的连接请求启动（latestConnectAttemptId === myConnectSeq 且当前无新授权会话）时才清理旧后台连接；
      // 若用户已手动建立新连接，旧请求的迟到返回绝不能触发 teardown 断开新连接。
      if (latestConnectAttemptId === myConnectSeq && authorizedSession === null) {
        await beginTeardown(reason, true, myConnectSeq)
      }
    }

    try {
      const rawResult = await transport.connect({
        host,
        port,
        clientId: position.clientId,
        username: endpoint.username || undefined,
        password: endpoint.password || undefined,
        topics
      })

      if (!isThisAttemptStillValid()) {
        await cleanupStaleAttemptOnly('stale-connect-resolved-after-switch')
        return { success: false, reason: 'cancelled-by-switch' }
      }

      const ok =
        typeof rawResult === 'boolean'
          ? rawResult
          : Boolean((rawResult as { success?: unknown })?.success ?? rawResult)

      if (!ok) {
        authorizedSession = null
        backendHasActiveOrPendingSession = false
        lifecycle.stopSession()
        applyConnectionState('error', false, null, 0)
        return { success: false, reason: 'connect-failed' }
      }

      const statusSnapshot = await transport.getStatus()
      if (!isThisAttemptStillValid()) {
        await cleanupStaleAttemptOnly('stale-get-status-resolved-after-switch')
        return { success: false, reason: 'cancelled-by-switch' }
      }

      reconcileStatus(statusSnapshot)
      state.controlArmed = false
      return {
        success: state.connected,
        reason: state.connected ? 'connected' : 'status-not-connected'
      }
    } catch (error) {
      if (!isThisAttemptStillValid()) {
        await cleanupStaleAttemptOnly('stale-connect-error-after-switch')
        return { success: false, reason: 'cancelled-by-switch' }
      }
      authorizedSession = null
      backendHasActiveOrPendingSession = false
      lifecycle.stopSession()
      state.lastError = error instanceof Error ? error.message : String(error)
      applyConnectionState('error', false, null, 0)
      console.error('[MQTT] 连接错误:', error)
      return { success: false, reason: 'connect-error', error: state.lastError }
    } finally {
      inFlightConnects = Math.max(0, inFlightConnects - 1)
    }
  }

  async function disconnect(reason = 'manual-disconnect'): Promise<void> {
    state.lastError = ''
    await beginTeardown(reason, true)
  }

  function markEndpointChanged(reason: string): void {
    state.needsManualReconnect = true
    const wasActiveOrPending =
      authorizedSession !== null ||
      backendHasActiveOrPendingSession ||
      state.connected ||
      state.status === 'connected' ||
      state.status === 'connecting' ||
      state.status === 'reconnecting'
    if (wasActiveOrPending) {
      void beginTeardown(`endpoint-${reason}`, true)
    }
  }

  function armControl(): boolean {
    if (
      disposed ||
      state.teardownInProgress ||
      !state.sessionReady ||
      !isSessionContextCurrentlyValid(authorizedSession) ||
      state.activeClientId !== authorizedSession.clientId
    ) {
      state.controlArmed = false
      return false
    }
    state.controlArmed = true
    return true
  }

  async function retryRuleListener(): Promise<boolean> {
    if (
      disposed ||
      state.teardownInProgress ||
      !state.connected ||
      !isSessionContextCurrentlyValid(authorizedSession)
    ) {
      return false
    }
    return await lifecycle.retry()
  }

  return {
    state,
    lifecycle,
    connect,
    disconnect,
    reconcileStatus,
    retryRuleListener,
    markEndpointChanged,
    armControl,
    releaseControl,
    waitForTeardown: () => teardownPromise ?? Promise.resolve(),
    onInvalidateSessionData(cb: () => void) {
      invalidateCallbacks.add(cb)
      return () => invalidateCallbacks.delete(cb)
    },
    onSessionTeamChange(cb: (team: Team | null) => void) {
      teamChangeCallbacks.add(cb)
      return () => teamChangeCallbacks.delete(cb)
    },
    onConnectionStateChange(
      cb: (snapshot: MqttConnectionStateSnapshot) => void
    ) {
      connectionStateCallbacks.add(cb)
      return () => connectionStateCallbacks.delete(cb)
    },
    onReleaseControl(cb: () => void) {
      releaseControlCallbacks.add(cb)
      return () => releaseControlCallbacks.delete(cb)
    },
    dispose() {
      if (disposed) return
      disposed = true
      stopRuleSwitchSubscription()
      releaseControl()
      lifecycle.dispose()
    }
  }
}

export interface MqttSessionRuntimeStores {
  clearSessionData: () => void
  setPerspectiveTeam: (team: Team | null) => void
  applyConnectionSnapshot: (snapshot: MqttConnectionStateSnapshot) => void
}

export interface MqttSessionRuntimeOptions {
  controller?: ReturnType<typeof createMqttSessionController>
  onStatus: (handler: (status: MqttStatus) => void) => Promise<UnlistenFn> | UnlistenFn
  getStatus: () => Promise<MqttStatus>
  stores: MqttSessionRuntimeStores
  disposeControllerOnDispose?: boolean
}

export function bindMqttSessionRuntime(options: MqttSessionRuntimeOptions): {
  ready: Promise<void>
  dispose: () => void
} {
  const controller = options.controller ?? mqttSessionController
  let disposed = false
  let stopBackendStatus: UnlistenFn | undefined

  const stopInvalidateSub = controller.onInvalidateSessionData(() => {
    if (disposed) return
    options.stores.clearSessionData()
  })

  const stopTeamSub = controller.onSessionTeamChange(team => {
    if (disposed) return
    options.stores.setPerspectiveTeam(team)
  })

  const stopConnSub = controller.onConnectionStateChange(snapshot => {
    if (disposed) return
    options.stores.applyConnectionSnapshot(snapshot)
  })

  options.stores.applyConnectionSnapshot({
    status: controller.state.status,
    connected: controller.state.connected,
    activeClientId: controller.state.activeClientId,
    reconnectAttempt: controller.state.reconnectAttempt,
    ruleListenerStatus: controller.state.ruleListenerStatus,
    ruleListenerError: controller.state.ruleListenerError,
    sessionReady: controller.state.connected && controller.state.ruleListenerStatus === 'ready'
  })

  const ready = (async () => {
    try {
      const unlisten = await options.onStatus(status => {
        if (!disposed) {
          controller.reconcileStatus(status)
        }
      })
      if (disposed) {
        unlisten()
        return
      }
      stopBackendStatus = unlisten
      try {
        const snapshot = await options.getStatus()
        if (!disposed) {
          controller.reconcileStatus(snapshot)
        }
      } catch (error) {
        console.warn('[startup] MQTT status snapshot unavailable', error)
      }
    } catch (error) {
      console.warn('[startup] Competition Rule MQTT status listener unavailable', error)
    }
  })()

  return {
    ready,
    dispose() {
      if (disposed) return
      disposed = true
      stopBackendStatus?.()
      stopBackendStatus = undefined
      stopInvalidateSub()
      stopTeamSub()
      stopConnSub()
      if (options.disposeControllerOnDispose) {
        controller.dispose()
      }
    }
  }
}

export const mqttSessionController = createMqttSessionController()
