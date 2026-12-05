import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { Team } from '@core/models/match/MatchState'

export type RuleListenerStatus = 'idle' | 'registering' | 'ready' | 'error'

export const useConnectionStore = defineStore('connection', () => {
  const connected = ref(false)
  const activeClientId = ref<string | null>(null)
  const perspectiveTeam = ref<Team | null>(null)
  const ruleListenerStatus = ref<RuleListenerStatus>('idle')
  const ruleListenerError = ref('')
  const sessionReady = computed(() => connected.value && ruleListenerStatus.value === 'ready')
  const messagesReceived = ref(0)
  const lastMessageTime = ref(0)
  function recordMessage(): void {
    messagesReceived.value += 1
    lastMessageTime.value = Date.now()
  }
  function resetSession(): void {
    connected.value = false
    activeClientId.value = null
    perspectiveTeam.value = null
    ruleListenerStatus.value = 'idle'
    ruleListenerError.value = ''
    messagesReceived.value = 0
    lastMessageTime.value = 0
  }
  return {
    connected,
    activeClientId,
    perspectiveTeam,
    ruleListenerStatus,
    ruleListenerError,
    sessionReady,
    messagesReceived,
    lastMessageTime,
    recordMessage,
    resetSession
  }
})
