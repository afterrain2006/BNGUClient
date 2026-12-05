import { nextTick, reactive, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useDashboardStore } from '@/state'
import { useHudTemplatesStore, type HudPanelTemplate } from '@/state/ui/hud-templates'
import { panelRegistry } from '@/state/ui/panels'
import type { DashboardLayoutConfig } from '@/ui/settings/DashboardConfigManager.vue'

export type HudWidgetConfig = NonNullable<HudPanelTemplate['widgets']>[number]

export interface PanelWidgetContainerHandle {
  addWidget: (styleId: string) => void
  getWidgets: () => HudWidgetConfig[]
  setWidgets: (widgets: HudWidgetConfig[]) => void
}

export interface DrawingLayerHandle {
  loadTemplateFromXML?: (xmlContent: string) => void
}

export interface UseCockpitHudOptions {
  getCurrentConfigFilename?: () => string
}

export function useCockpitHud(options: UseCockpitHudOptions = {}) {
  const store = useDashboardStore()
  const hudTemplatesStore = useHudTemplatesStore()
  const { isHudInteractive, isDrawingMode } = storeToRefs(store)

  const panelVisibility = reactive<Record<string, boolean>>({})

  function syncDefaultPanelVisibility(
    templates: typeof hudTemplatesStore.templates = hudTemplatesStore.templates
  ): void {
    Object.values(templates).forEach((template) => {
      if (panelVisibility[template.title] === undefined) {
        panelVisibility[template.title] = template.options.defaultVisible !== false
      }
    })
  }

  syncDefaultPanelVisibility()

  // 监听模板加载，自动更新 panelVisibility
  hudTemplatesStore.$subscribe((_mutation, state) => {
    syncDefaultPanelVisibility(state.templates)
  })

  // ==================== HUD 上下文菜单与重命名状态 ====================
  const contextMenu = ref({
    visible: false,
    x: 0,
    y: 0,
    type: 'create',
    target: ''
  })

  function handleHudContextMenu(event: MouseEvent): void {
    if (!isHudInteractive.value) return
    event.preventDefault()
    contextMenu.value = {
      visible: true,
      x: event.clientX,
      y: event.clientY,
      type: 'create',
      target: ''
    }
  }

  function handlePanelContextMenu(payload: { event: MouseEvent; title: string }): void {
    if (!isHudInteractive.value) return
    const { event, title } = payload
    contextMenu.value = {
      visible: true,
      x: event.clientX,
      y: event.clientY,
      type: 'panel',
      target: title
    }
  }

  function closeContextMenu(): void {
    contextMenu.value.visible = false
  }

  function dismissContextMenu(): boolean {
    if (!contextMenu.value.visible) return false
    closeContextMenu()
    return true
  }

  const renameModal = reactive({
    visible: false,
    targetId: '',
    currentTitle: '',
    newTitle: ''
  })

  function dismissRenameModal(): boolean {
    if (!renameModal.visible) return false
    renameModal.visible = false
    return true
  }

  function handleRenamePanel(title: string): void {
    const entry = Object.entries(hudTemplatesStore.templates).find(([_, t]) => t.title === title)
    if (!entry) {
      console.error('Template not found for title:', title)
      return
    }
    const [id] = entry
    renameModal.targetId = id
    renameModal.currentTitle = title
    renameModal.newTitle = title
    renameModal.visible = true
  }

  async function confirmRename(): Promise<void> {
    if (renameModal.newTitle && renameModal.newTitle !== renameModal.currentTitle) {
      if (typeof hudTemplatesStore.renameTemplate !== 'function') {
        console.error('renameTemplate method is missing on store!', hudTemplatesStore)
        globalThis.alert?.('功能未就绪，请刷新页面重试')
        return
      }
      await hudTemplatesStore.renameTemplate(renameModal.targetId, renameModal.newTitle)

      const oldTitle = renameModal.currentTitle
      const newTitle = renameModal.newTitle
      if (panelVisibility[oldTitle] !== undefined) {
        const isVisible = panelVisibility[oldTitle]
        delete panelVisibility[oldTitle]
        panelVisibility[newTitle] = isVisible
      }
    }
    renameModal.visible = false
  }

  // ==================== 绘图层与自定义面板容器引用 ====================
  const drawingLayerRef = ref<DrawingLayerHandle | null>(null)
  const panelContainerRefs = reactive<Record<string, PanelWidgetContainerHandle | null>>({})

  function setDrawingLayerRef(el: DrawingLayerHandle | null): void {
    drawingLayerRef.value = el
  }

  function setPanelContainerRef(title: string, el: PanelWidgetContainerHandle | null): void {
    if (el) {
      panelContainerRefs[title] = el
    } else {
      delete panelContainerRefs[title]
    }
  }

  // ==================== 面板与组件编辑动作 ====================
  function handleCreateWidget(payload: { panelName: string; styleId: string } | string): void {
    if (typeof payload === 'string') {
      console.log('创建新组件 (旧版):', payload)
      return
    }

    console.log('创建组件:', payload)

    const containerRef = panelContainerRefs[payload.panelName]
    if (!containerRef) {
      console.error(`未找到面板 "${payload.panelName}" 的容器`)
      console.log('可用的面板:', Object.keys(panelContainerRefs))
      return
    }

    containerRef.addWidget(payload.styleId)
    console.log(`已在 "${payload.panelName}" 中添加组件 "${payload.styleId}"`)
  }

  function handleEditPanel(target: string): void {
    console.log('编辑组件:', target)
  }

  async function handleDeletePanel(target: string): Promise<void> {
    console.log('删除组件:', target)

    const entry = Object.entries(hudTemplatesStore.templates).find(([_, t]) => t.title === target)
    if (entry) {
      const [id] = entry
      const isBuiltInPanel = ['vehicle-attitude', 'module-status', 'robot-status'].includes(id)

      if (isBuiltInPanel) {
        globalThis.alert?.('系统内置窗口无法删除，只能隐藏')
        return
      }

      if (globalThis.window?.api?.dashboardConfig) {
        const usageResult = await globalThis.window.api.dashboardConfig.checkPanelUsage(id)
        if (usageResult.success && usageResult.usedBy.length > 0) {
          const currentConfig = options.getCurrentConfigFilename?.() || ''
          const otherConfigsUsingPanel = usageResult.usedBy.filter(
            (c: { filename: string; name: string }) => c.filename !== currentConfig
          )

          if (otherConfigsUsingPanel.length > 0) {
            const configNames = otherConfigsUsingPanel
              .map((c: { name: string }) => c.name)
              .join('、')
            globalThis.alert?.(
              `无法删除窗口 "${target}"，该窗口正被以下配置使用：\n${configNames}\n\n如需删除，请先从这些配置中移除该窗口。`
            )
            return
          }
        }
      }

      const confirmed =
        typeof globalThis.confirm === 'function'
          ? globalThis.confirm(`确定要删除窗口 "${target}" 吗？此操作不可恢复。`)
          : true
      if (!confirmed) {
        return
      }

      if (typeof hudTemplatesStore.deleteTemplate === 'function') {
        await hudTemplatesStore.deleteTemplate(id)
      }
      if (panelVisibility[target] !== undefined) {
        delete panelVisibility[target]
      }
    } else if (panelVisibility[target] !== undefined) {
      panelVisibility[target] = false
    }
  }

  function handleToggleDrawingMode(): void {
    store.setDrawingMode(!isDrawingMode.value)
    console.log('切换绘图模式:', !isDrawingMode.value)
  }

  function handleTogglePanel(target: string): void {
    console.log('切换组件可见性:', target)
    if (panelVisibility[target] !== undefined) {
      panelVisibility[target] = !panelVisibility[target]
    }
  }

  async function handleAddCustomPanel(): Promise<void> {
    console.log('新建自定义窗口')
    if (typeof hudTemplatesStore.createCustomTemplate !== 'function') {
      console.error('createCustomTemplate method is missing on store!', hudTemplatesStore)
      globalThis.alert?.('功能未就绪，请刷新页面重试')
      return
    }
    await hudTemplatesStore.createCustomTemplate()
    syncDefaultPanelVisibility()
  }

  function handleManageComponents(target: string): void {
    console.log('管理组件排布:', target)
  }

  function loadPanelWidgets(): void {
    Object.entries(hudTemplatesStore.templates).forEach(([_id, template]) => {
      if (template.widgets && template.widgets.length > 0) {
        const containerRef = panelContainerRefs[template.title]
        if (containerRef) {
          containerRef.setWidgets(template.widgets)
          console.log(
            `[Dashboard] 加载面板 "${template.title}" 的组件配置:`,
            template.widgets.length
          )
        }
      }
    })
  }

  async function handleWidgetsUpdated(panelTitle: string): Promise<void> {
    const containerRef = panelContainerRefs[panelTitle]
    if (containerRef) {
      const widgets = containerRef.getWidgets()
      const template = Object.entries(hudTemplatesStore.templates).find(
        ([_, t]) => t.title === panelTitle
      )
      if (template) {
        await hudTemplatesStore.saveWidgetsToTemplate(template[0], widgets)
        console.log(`[Dashboard] 自动保存面板 "${panelTitle}" 的组件配置`)
      }
    }
  }

  async function savePanelWidgets(): Promise<void> {
    for (const [title, containerRef] of Object.entries(panelContainerRefs)) {
      if (containerRef) {
        const widgets = containerRef.getWidgets()
        const template = Object.entries(hudTemplatesStore.templates).find(
          ([_, t]) => t.title === title
        )
        if (template && widgets.length > 0) {
          await hudTemplatesStore.saveWidgetsToTemplate(template[0], widgets)
          console.log(`[Dashboard] 保存面板 "${title}" 的组件配置:`, widgets.length)
        }
      }
    }
  }

  // 监听编辑模式变化，退出时自动保存
  watch(isHudInteractive, async (newValue, oldValue) => {
    if (oldValue === true && newValue === false) {
      console.log('[Dashboard] 退出编辑模式，保存组件配置...')
      await savePanelWidgets()
    }
  })

  function handleCreateGraphic(payload: unknown): void {
    console.log('创建图形:', payload)
  }

  function handlePlaceGraphicTemplate(payload: {
    category: string
    template: { filename: string; content: string }
  }): void {
    console.log('放置组件模板:', payload)

    if (!drawingLayerRef.value) {
      console.error('绘图层未初始化')
      return
    }

    if (!isDrawingMode.value) {
      store.setDrawingMode(true)
      void nextTick(() => {
        if (drawingLayerRef.value?.loadTemplateFromXML) {
          drawingLayerRef.value.loadTemplateFromXML(payload.template.content)
          console.log(`已加载模板: ${payload.template.filename}`)
        }
      })
    } else if (drawingLayerRef.value.loadTemplateFromXML) {
      drawingLayerRef.value.loadTemplateFromXML(payload.template.content)
      console.log(`已加载模板: ${payload.template.filename}`)
    }
  }

  // ==================== Dashboard 布局配置导入导出 ====================
  function getCurrentDashboardConfig(): DashboardLayoutConfig {
    const panelsConfig: DashboardLayoutConfig['panels'] = []

    Object.entries(hudTemplatesStore.templates).forEach(([id, template]) => {
      const isVisible = panelVisibility[template.title] !== false
      const panelInfo = panelRegistry.get(template.title)

      let currentPosition = {
        top: template.position.top,
        left: template.position.left,
        right: template.position.right,
        bottom: template.position.bottom
      }
      let currentSize = {
        width: template.size.width,
        height: template.size.height
      }

      if (panelInfo) {
        const actualPosition = panelInfo.getPosition()
        currentPosition = {
          top: actualPosition.top,
          left: actualPosition.left,
          right: actualPosition.right,
          bottom: actualPosition.bottom
        }
        currentSize = {
          width: actualPosition.width,
          height: actualPosition.height
        }
      }

      panelsConfig.push({
        id,
        title: template.title,
        visible: isVisible,
        position: currentPosition,
        size: currentSize,
        options: {
          hideTitleBar: template.options.hideTitleBar,
          transparent: template.options.transparent,
          opacity: template.options.opacity
        }
      })
    })

    return {
      name: '',
      version: '1.0',
      createdAt: new Date().toISOString(),
      modifiedAt: new Date().toISOString(),
      panels: panelsConfig
    }
  }

  function handleDashboardConfigLoaded(config: DashboardLayoutConfig): void {
    console.log('[Dashboard] 加载界面配置:', config.name)

    for (const panelConfig of config.panels) {
      panelVisibility[panelConfig.title] = panelConfig.visible

      const template = hudTemplatesStore.templates[panelConfig.id]
      if (template) {
        template.position = panelConfig.position
        template.size = panelConfig.size
        template.options.hideTitleBar = panelConfig.options.hideTitleBar
        template.options.transparent = panelConfig.options.transparent
        template.options.opacity = panelConfig.options.opacity
      }

      const panelInfo = panelRegistry.get(panelConfig.title)
      if (panelInfo) {
        panelInfo.setPosition({
          top: panelConfig.position.top,
          left: panelConfig.position.left,
          right: panelConfig.position.right,
          bottom: panelConfig.position.bottom,
          width: panelConfig.size.width,
          height: panelConfig.size.height
        })
      }
    }

    console.log('[Dashboard] 配置应用完成，已更新', config.panels.length, '个面板')
  }

  function handleDashboardConfigChanged(filename: string): void {
    console.log('[Dashboard] 配置已切换:', filename || '默认配置')
  }

  async function initializeHudTemplates(): Promise<void> {
    await hudTemplatesStore.loadTemplates()
    syncDefaultPanelVisibility()
    await nextTick()
    loadPanelWidgets()
  }

  return {
    hudTemplatesStore,
    panelVisibility,
    contextMenu,
    renameModal,
    drawingLayerRef,
    panelContainerRefs,
    setDrawingLayerRef,
    setPanelContainerRef,
    handleHudContextMenu,
    handlePanelContextMenu,
    closeContextMenu,
    dismissContextMenu,
    handleRenamePanel,
    confirmRename,
    dismissRenameModal,
    handleCreateWidget,
    handleEditPanel,
    handleDeletePanel,
    handleToggleDrawingMode,
    handleTogglePanel,
    handleAddCustomPanel,
    handleManageComponents,
    loadPanelWidgets,
    handleWidgetsUpdated,
    savePanelWidgets,
    handleCreateGraphic,
    handlePlaceGraphicTemplate,
    getCurrentDashboardConfig,
    handleDashboardConfigLoaded,
    handleDashboardConfigChanged,
    initializeHudTemplates
  }
}

export type CockpitHudController = ReturnType<typeof useCockpitHud>
