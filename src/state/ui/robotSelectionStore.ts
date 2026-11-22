import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { RobotConfigFile, RobotMapping } from '@/config/robot-config'

const BUILTIN_ROBOT_MAPPINGS: Record<string, RobotMapping> = {
  '红方1号重装': { type: 'heavy', team: 'red', number: 1, id: 1 },
  '蓝方1号重装': { type: 'heavy', team: 'blue', number: 1, id: 101 },
  '红方1号英雄': { type: 'hero', team: 'red', number: 1, id: 1 },
  '蓝方1号英雄': { type: 'hero', team: 'blue', number: 1, id: 101 },
  '红方2号工程': { type: 'engineer', team: 'red', number: 2, id: 2 },
  '蓝方2号工程': { type: 'engineer', team: 'blue', number: 2, id: 102 },
  '红方3号步兵': { type: 'infantry', team: 'red', number: 3, id: 3 },
  '蓝方3号步兵': { type: 'infantry', team: 'blue', number: 3, id: 103 },
  '红方4号步兵': { type: 'infantry', team: 'red', number: 4, id: 4 },
  '蓝方4号步兵': { type: 'infantry', team: 'blue', number: 4, id: 104 },
  '红方5号步兵': { type: 'infantry', team: 'red', number: 5, id: 5 },
  '蓝方5号步兵': { type: 'infantry', team: 'blue', number: 5, id: 105 },
  '红方6号无人机': { type: 'drone', team: 'red', number: 6, id: 6 },
  '蓝方6号无人机': { type: 'drone', team: 'blue', number: 6, id: 106 },
  '红方7号哨兵': { type: 'sentry', team: 'red', number: 7, id: 7 },
  '蓝方7号哨兵': { type: 'sentry', team: 'blue', number: 7, id: 107 },
  '红方雷达站': { type: 'radar', team: 'red', number: 9, id: 9 },
  '蓝方雷达站': { type: 'radar', team: 'blue', number: 9, id: 109 }
}

// UI selection only ("查看机器人"). Never used to route incoming telemetry or change MQTT operator identity.
export const useRobotSelectionStore = defineStore('robotSelection', () => {
  const selectedRobotName = ref('')
  const config = ref<RobotConfigFile>({
    robotMappings: { ...BUILTIN_ROBOT_MAPPINGS }
  })
  const selectedRobotId = computed(() => config.value.robotMappings?.[selectedRobotName.value]?.id ?? 0)
  let loading: Promise<void> | undefined
  async function loadMappings(): Promise<void> {
    const win = (globalThis as { window?: Window & typeof globalThis }).window
    loading ??= Promise.resolve(win?.api?.getRobotConfig?.())
      .then((value: RobotConfigFile | undefined) => {
        config.value = {
          ...value,
          robotMappings: {
            ...BUILTIN_ROBOT_MAPPINGS,
            ...(value?.robotMappings ?? {})
          }
        }
      })
      .catch(() => {
        config.value = { robotMappings: { ...BUILTIN_ROBOT_MAPPINGS } }
      })
    await loading
  }
  async function selectRobot(name: string): Promise<void> {
    selectedRobotName.value = name
    await loadMappings()
  }
  return { selectedRobotName, selectedRobotId, config, loadMappings, selectRobot }
})
