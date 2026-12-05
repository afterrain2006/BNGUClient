import type { ComputedRef, InjectionKey, Ref } from 'vue'
import type { WizardStepKey } from '@core/rules/configSchema'
import type { DashboardLayoutConfig } from '@/ui/settings/DashboardConfigManager.vue'
import type { GlobalHotkeyAction, GlobalHotkeys } from '@/ui/cockpit/useCockpitInput'
import type { UdpCodecOption } from '@/ui/cockpit/useCockpitVideo'
import type { UdpRuntimePhase, ValidatedUdpSnapshot } from '@/communication/udp/udpEndpoint'

export interface CustomSettingsBridge {
  openSetupWizard: (step?: WizardStepKey) => void
  customHudMode: Ref<boolean>
  setCustomHudMode: (enabled: boolean) => void
  focusMode: Ref<boolean>
  toggleFocusMode: () => void
  openWorkbench: () => void
  openCrosshairSettings: () => void
  toggleHudEdit: () => void
  videoZoom: ComputedRef<number>
  setVideoZoom: (value: number) => void
  resetVideoZoom: () => void
  codecOptions: ComputedRef<UdpCodecOption[]>
  udpDecoderBackendLabel: ComputedRef<string>
  udpOutputResolutionLabel: ComputedRef<string>
  udpRuntimePhase: ComputedRef<UdpRuntimePhase>
  udpRuntimeLabel: ComputedRef<string>
  startUdpStream: (snapshot: ValidatedUdpSnapshot) => void
  stopUdpStream: () => void
  handleVideoConnected: (connected: boolean) => void
  handleRobotChange: (robotName: string) => void
  globalHotkeys: ComputedRef<GlobalHotkeys>
  recordingHotkeyAction: ComputedRef<GlobalHotkeyAction | null>
  startHotkeyRecording: (action: GlobalHotkeyAction) => void
  cancelHotkeyRecording: () => void
  handleHotkeyRecorderKeydown: (event: KeyboardEvent) => void
  resetGlobalHotkeys: () => void
  getCurrentDashboardConfig: () => DashboardLayoutConfig
  handleDashboardConfigLoaded: (config: DashboardLayoutConfig) => void
  handleDashboardConfigChanged: (filename: string) => void
  setCurrentDashboardConfigFilename: (filename: string) => void
}

export const CUSTOM_SETTINGS_BRIDGE_KEY: InjectionKey<CustomSettingsBridge> =
  Symbol('CustomSettingsBridge')
