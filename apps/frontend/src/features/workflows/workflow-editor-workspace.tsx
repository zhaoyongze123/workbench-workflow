import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useBlocker, useNavigate } from '@tanstack/react-router'
import type {
  JsonValue,
  WorkflowImportWarning,
} from '@workbench-workflow/contracts'
import { ReactFlowProvider } from '@xyflow/react'
import { toast } from 'sonner'
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@/components/ui/resizable'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import {
  invalidateRunData,
  invalidateWorkflowData,
  queryKeys,
} from '@/features/operations/queries'
import { useRunStream } from '@/features/operations/use-run-stream'
import * as api from './api/workflows-api'
import { WorkflowCanvas } from './components/workflow-canvas'
import { downloadWorkflowJson } from './lib/download-workflow-json'
import {
  WorkflowEditorGuide,
  shouldShowFirstWorkflowGuide,
} from './workflow-editor-guide'
import { NodeConfigPanel, type NodeConfigPanelTab } from './node-config-panel'
import {
  useWorkflowEditorStore,
  type NodeRunStatus,
} from './store/workflow-editor-store'
import { ValidationIssuesDialog } from './validation-issues-dialog'
import { WorkflowToolbar, type AutoSaveStatus } from './workflow-toolbar'

function formatError(error: unknown): string {
  if (error instanceof api.ApiError) {
    return error.issues.length > 0
      ? `${error.message}：${error.issues.join('；')}`
      : error.message
  }
  return error instanceof Error ? error.message : String(error)
}

function formatClockTime(isoOrDate: string | Date): string {
  const date = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
}

function deriveNodeRunStatuses(
  run: api.RunView
): Record<string, NodeRunStatus> {
  const statuses: Record<string, NodeRunStatus> = {}
  for (const task of run.tasks) {
    if (!task.referenceTaskName) continue
    const nodeId = task.referenceTaskName.replace(/(__\d+)+$/, '')
    const current = statuses[nodeId]
    let nextStatus: NodeRunStatus = 'pending'
    if (task.status === 'COMPLETED') {
      nextStatus = 'success'
    } else if (
      task.status === 'FAILED' ||
      task.status === 'FAILED_WITH_TERMINAL_ERROR' ||
      task.status === 'TIMED_OUT' ||
      task.status === 'TERMINATED'
    ) {
      nextStatus = 'error'
    } else if (task.status === 'IN_PROGRESS') {
      nextStatus = 'running'
    }
    const priority: Record<NodeRunStatus, number> = {
      pending: 0,
      success: 1,
      running: 2,
      error: 3,
    }
    if (!current || priority[nextStatus] >= priority[current]) {
      statuses[nodeId] = nextStatus
    }
  }
  return statuses
}

interface WorkflowEditorWorkspaceProps {
  initialWorkflow: api.WorkflowDraftResponse
  workflows: api.WorkflowSummary[]
  nodeId?: string
  testRunId?: string
}

const AUTOSAVE_DEBOUNCE_MS = 2000
const EDITOR_PANEL_SIZE_KEY = 'workbench-workflow:editor-panel-size'

function readSavedPanelSize(): string {
  try {
    const raw = localStorage.getItem(EDITOR_PANEL_SIZE_KEY)
    if (raw && /^\d+px$/.test(raw)) {
      const px = Number(raw.slice(0, -2))
      if (px >= 320 && px <= 760) return raw
    }
  } catch {
    // ignore storage errors
  }
  return '380px'
}

/**
 * 工作流画布编辑器工作区：
 * - 左侧可折叠节点库 + 中央 React Flow 画布 + 右侧配置/运行/版本面板
 * - 草稿自动保存防丢失（2 秒防抖 + 页面离开提醒）
 * - 运行过程通过 SSE 实时点亮画布节点（异常时自动降级轮询）
 */
export function WorkflowEditorWorkspace({
  initialWorkflow,
  workflows,
  nodeId,
  testRunId,
}: WorkflowEditorWorkspaceProps) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [importWarnings, setImportWarnings] = useState(
    () =>
      queryClient.getQueryData<WorkflowImportWarning[]>(
        api.workflowImportWarningsKey(initialWorkflow.id)
      ) ?? []
  )
  useEffect(() => {
    queryClient.removeQueries({
      queryKey: api.workflowImportWarningsKey(initialWorkflow.id),
      exact: true,
    })
  }, [initialWorkflow.id, queryClient])
  const [workflow, setWorkflow] = useState(initialWorkflow)
  const [activeTab, setActiveTab] = useState<NodeConfigPanelTab>('properties')
  const [saving, setSaving] = useState(false)
  const [autoSaveStatus, setAutoSaveStatus] = useState<AutoSaveStatus>('idle')
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null)
  const [publishing, setPublishing] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [activeRunId, setActiveRunId] = useState<string | null>(null)
  const [validationResult, setValidationResult] =
    useState<api.WorkflowValidationResponse | null>(null)
  const [validationOpen, setValidationOpen] = useState(
    () => importWarnings.length > 0
  )
  const [validating, setValidating] = useState(false)
  const [isDesktopPanel, setIsDesktopPanel] = useState(
    () => window.matchMedia('(min-width: 768px)').matches
  )
  const [mobilePanelOpen, setMobilePanelOpen] = useState(
    Boolean(nodeId) && !isDesktopPanel
  )
  const [guideOpen, setGuideOpen] = useState(() =>
    shouldShowFirstWorkflowGuide(
      initialWorkflow.canvas,
      initialWorkflow.business
    )
  )
  const runsRefreshRef = useRef<(() => Promise<void>) | null>(null)
  const deletedRef = useRef(false)
  const savingPromiseRef = useRef<Promise<boolean> | null>(null)
  const draftRevisionRef = useRef(initialWorkflow.draftRevision)
  const persistedDraftRef = useRef({
    canvas: initialWorkflow.canvas,
    business: initialWorkflow.business,
  })
  const persistedNameRef = useRef(initialWorkflow.name)

  useEffect(() => {
    const query = window.matchMedia('(min-width: 768px)')
    const handleChange = () => {
      setIsDesktopPanel(query.matches)
      if (query.matches) setMobilePanelOpen(false)
    }
    query.addEventListener('change', handleChange)
    return () => query.removeEventListener('change', handleChange)
  }, [])

  const {
    canvas,
    business,
    dirty,
    liveValidation,
    markSaved,
    focusNode,
    setNodeRunStatuses,
  } = useWorkflowEditorStore()

  // 保存时用于比对当前草稿引用，防止保存请求返回前用户继续编辑而被误标为 clean
  const latestDraftRef = useRef({ canvas, business })
  useEffect(() => {
    if (
      latestDraftRef.current.canvas === canvas &&
      latestDraftRef.current.business === business
    )
      return
    latestDraftRef.current = { canvas, business }
    setValidationResult(null)
    setValidationOpen(false)
    setImportWarnings([])
  }, [canvas, business])

  const persistDraft = useCallback(
    async (
      options: { silent?: boolean; name?: string } = {}
    ): Promise<boolean> => {
      // 所有保存入口串行化，等待期间重新读取最新的编辑内容和修订号。
      for (;;) {
        const pending = savingPromiseRef.current
        if (pending) {
          if (!(await pending)) return false
          continue
        }
        const current = latestDraftRef.current
        if (
          current.canvas === persistedDraftRef.current.canvas &&
          current.business === persistedDraftRef.current.business &&
          (!options.name || options.name === persistedNameRef.current)
        )
          return true
        if (options.silent) {
          setAutoSaveStatus('saving')
        } else {
          setSaving(true)
        }
        const snapshotCanvas = current.canvas
        const snapshotBusiness = current.business
        const savePromise = (async (): Promise<boolean> => {
          try {
            const saved = await api.saveWorkflowDraft(workflow.id, {
              ...(options.name ? { name: options.name } : {}),
              expectedDraftRevision: draftRevisionRef.current,
              canvas: snapshotCanvas,
              business: snapshotBusiness,
            })
            queryClient.setQueryData(queryKeys.workflow(saved.id), saved)
            draftRevisionRef.current = saved.draftRevision
            persistedDraftRef.current = {
              canvas: snapshotCanvas,
              business: snapshotBusiness,
            }
            if (saved.name) persistedNameRef.current = saved.name
            setWorkflow((prev) => ({
              ...prev,
              publishedVersion: saved.publishedVersion,
              publishedInputSchema: saved.publishedInputSchema,
              publishedVersionLabel: saved.publishedVersionLabel,
              publishedDefinition: saved.publishedDefinition,
              publishedSnapshot: saved.publishedSnapshot,
              hasUnpublishedChanges: saved.hasUnpublishedChanges,
              ...(saved.name ? { name: saved.name } : {}),
              draftRevision: saved.draftRevision,
              updatedAt: saved.updatedAt,
            }))
            const unchangedDuringRequest =
              latestDraftRef.current.canvas === snapshotCanvas &&
              latestDraftRef.current.business === snapshotBusiness
            if (unchangedDuringRequest) {
              markSaved()
            }
            setLastSavedAt(formatClockTime(saved.updatedAt))
            setAutoSaveStatus(unchangedDuringRequest ? 'saved' : 'idle')
            void invalidateWorkflowData(queryClient)
            if (!options.silent && unchangedDuringRequest) {
              toast.success('草稿已保存')
            }
            return true
          } catch (error) {
            setAutoSaveStatus('error')
            if (
              !options.silent ||
              (error instanceof api.ApiError && error.status === 409)
            ) {
              toast.error(`保存失败：${formatError(error)}`)
            }
            return false
          } finally {
            savingPromiseRef.current = null
            if (!options.silent) {
              setSaving(false)
            }
          }
        })()
        savingPromiseRef.current = savePromise
        if (!(await savePromise)) return false
      }
    },
    [workflow.id, markSaved, queryClient]
  )

  const handleSave = () => persistDraft({ silent: false })

  // 草稿自动保存防丢失：每次改动 2 秒后自动持久化
  useEffect(() => {
    if (!dirty || saving || publishing) return
    const timer = window.setTimeout(() => {
      void persistDraft({ silent: true })
    }, AUTOSAVE_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [dirty, canvas, business, saving, publishing, persistDraft])

  // 统一覆盖面包屑、侧栏、流程切换和浏览器后退。慢保存期间的编辑也要提交完成。
  useBlocker({
    enableBeforeUnload: dirty,
    shouldBlockFn: async ({ current, next }) => {
      if (deletedRef.current || current.pathname === next.pathname) return false
      if (await persistDraft({ silent: true })) return false
      toast.error('离开前保存失败，已留在编辑器，请先处理保存冲突或重试')
      return true
    },
  })

  const runValidation = async (openDialog = true) => {
    setValidating(true)
    if (openDialog) setValidationOpen(true)
    try {
      const result = await api.validateWorkflow(workflow.id, {
        canvas,
        business,
      })
      setValidationResult(result)
      setImportWarnings([])
      return result
    } catch (error) {
      toast.error(`校验失败：${formatError(error)}`)
      return null
    } finally {
      setValidating(false)
    }
  }

  const handlePublish = async (options?: api.PublishWorkflowOptions) => {
    setPublishing(true)
    try {
      const saved = await persistDraft({ silent: true })
      if (!saved) {
        toast.error('发布前保存失败，请先处理保存冲突或重试')
        return
      }

      const validation = await runValidation(false)
      if (!validation) return
      if (!validation.valid) {
        const errors = validation.issues.filter(
          (issue) => issue.severity === 'error'
        ).length
        setValidationOpen(true)
        toast.error(`发布前检查存在 ${errors} 个阻断问题，请先修复`)
        return
      }

      const result = await api.publishWorkflow(
        workflow.id,
        draftRevisionRef.current,
        options
      )
      setWorkflow((prev) => ({
        ...prev,
        publishedVersion: result.version,
        publishedVersionLabel: result.versionLabel,
        hasUnpublishedChanges: result.hasUnpublishedChanges,
        publishedInputSchema: result.publishedInputSchema,
        publishedDefinition: result.workflowDef,
        publishedSnapshot: result.publishedSnapshot,
      }))
      setValidationOpen(false)
      void invalidateWorkflowData(queryClient)
      void queryClient.invalidateQueries({
        queryKey: queryKeys.workflowCapabilities(workflow.id),
      })
      toast.success(`已发布 v${result.versionLabel}，正式运行将使用该稳定版本`)
    } catch (error) {
      toast.error(`发布失败：${formatError(error)}`)
      const validation = await api
        .validateWorkflow(workflow.id, { canvas, business })
        .catch(() => null)
      if (validation) {
        setValidationResult(validation)
        setValidationOpen(true)
      }
    } finally {
      setPublishing(false)
    }
  }

  const handleRenameWorkflow = async (name: string) => {
    const saved = await persistDraft({ name, silent: true })
    if (!saved) throw new Error('重命名保存失败，请检查草稿冲突后重试')
  }

  const handleExportWorkflow = async () => {
    setExporting(true)
    try {
      const saved = await persistDraft({ silent: true })
      if (!saved) {
        toast.error('导出前保存失败，仍可在当前页面重试保存')
        return
      }
      const exported = await api.exportWorkflowDefinition(workflow.id)
      downloadWorkflowJson(exported, workflow.name)
      toast.success('已导出工作流定义 JSON')
    } catch (error) {
      toast.error(`导出失败：${formatError(error)}`)
    } finally {
      setExporting(false)
    }
  }

  const handleDuplicateWorkflow = async () => {
    setExporting(true)
    try {
      const saved = await persistDraft({ silent: true })
      if (!saved) throw new Error('复制前保存失败，请先恢复草稿保存')
      const exported = await api.exportWorkflowDefinition(workflow.id)
      const imported = await api.importWorkflowDefinition({
        name: `${workflow.name}（副本）`,
        definition: exported,
      })
      queryClient.setQueryData(
        api.workflowImportWarningsKey(imported.workflow.id),
        imported.warnings
      )
      await invalidateWorkflowData(queryClient)
      toast.success(`已复制工作流「${imported.workflow.name}」`)
      await navigate({
        to: '/workflows/$workflowId',
        params: { workflowId: imported.workflow.id },
      })
    } catch (error) {
      toast.error(`复制失败：${formatError(error)}`)
    } finally {
      setExporting(false)
    }
  }

  const handleDeleteWorkflow = async () => {
    try {
      await api.deleteWorkflow(workflow.id)
      deletedRef.current = true
      await invalidateWorkflowData(queryClient)
      toast.success(`已删除工作流「${workflow.name}」`)
      await navigate({ to: '/workflows' })
    } catch (error) {
      toast.error(`删除失败：${formatError(error)}`)
    }
  }

  const handleRun = async (
    input: Record<string, JsonValue>,
    expectedVersion: number
  ) => {
    const started = await api.startWorkflowRun(
      workflow.id,
      input,
      expectedVersion
    )
    setSelectedRunId(started.runId)
    setActiveRunId(started.runId)
    setActiveTab('runs')
    void invalidateRunData(queryClient, started.runId)
  }

  const handleTestRun = async (
    input: Record<string, JsonValue>,
    options?: { nodeId?: string }
  ) => {
    const started = await api.startDraftTestRun(workflow.id, {
      input,
      ...(options?.nodeId ? { nodeId: options.nodeId } : {}),
      canvas,
      business,
    })
    setSelectedRunId(started.runId)
    setActiveRunId(started.runId)
    setActiveTab('runs')
    void invalidateRunData(queryClient, started.runId)
    toast.success(
      options?.nodeId
        ? '已启动单节点测试（基于当前草稿快照）'
        : '已启动草稿流程测试（不影响已发布版本）'
    )
  }

  const handleRollbackVersion = async (version: number) => {
    try {
      const result = await api.rollbackWorkflowVersion(workflow.id, version)
      setWorkflow((prev) => ({
        ...prev,
        publishedVersion: result.version,
        publishedVersionLabel: result.versionLabel,
        publishedInputSchema: result.publishedInputSchema,
        hasUnpublishedChanges: result.hasUnpublishedChanges,
        publishedDefinition: result.workflowDef,
        publishedSnapshot: result.publishedSnapshot,
      }))
      void invalidateWorkflowData(queryClient)
      toast.success(
        `已切换到发布版本 ${api.formatWorkflowVersion(result.version, result.versionLabel)}，当前草稿不受影响`
      )
    } catch (error) {
      toast.error(`回滚失败：${formatError(error)}`)
      throw error
    }
  }

  // 实时 SSE 执行进度流：节点状态随运行逐步点亮
  const streamState = useRunStream(activeRunId, {
    enabled: Boolean(activeRunId),
    onUpdate: (run) => {
      setNodeRunStatuses(deriveNodeRunStatuses(run))
    },
    onComplete: (run) => {
      setNodeRunStatuses(deriveNodeRunStatuses(run))
      setActiveRunId(null)
      const prefix = run.kind === 'test' ? '草稿测试' : '工作流运行'
      if (run.status === 'COMPLETED') {
        toast.success(`${prefix}已完成`)
      } else {
        toast.error(`${prefix}失败：${run.reasonForIncompletion ?? run.status}`)
      }
      void runsRefreshRef.current?.()
    },
  })

  // SSE 降级兜底：仅当 EventSource 不可用或连接失败时启用轻量轮询
  useEffect(() => {
    if (!activeRunId || streamState !== 'fallback') return
    let cancelled = false
    let timer: number | undefined
    const poll = async () => {
      try {
        const run = await api.getWorkflowRun(activeRunId)
        if (cancelled) return
        setNodeRunStatuses(deriveNodeRunStatuses(run))
        if (['COMPLETED', 'FAILED', 'TERMINATED'].includes(run.status)) {
          setActiveRunId(null)
          const prefix = run.kind === 'test' ? '草稿测试' : '工作流运行'
          if (run.status === 'COMPLETED') {
            toast.success(`${prefix}已完成`)
          } else {
            toast.error(
              `${prefix}失败：${run.reasonForIncompletion ?? run.status}`
            )
          }
          void runsRefreshRef.current?.()
          void invalidateRunData(queryClient, run.runId)
          return
        }
        timer = window.setTimeout(() => void poll(), 1000)
      } catch (error) {
        if (!cancelled) {
          toast.error(`查询运行状态失败：${formatError(error)}`)
          setActiveRunId(null)
        }
      }
    }
    void poll()
    return () => {
      cancelled = true
      if (timer) window.clearTimeout(timer)
    }
  }, [activeRunId, streamState, queryClient, setNodeRunStatuses])

  const configPanel = (
    <NodeConfigPanel
      activeTab={activeTab}
      onActiveTabChange={setActiveTab}
      onRenameWorkflow={handleRenameWorkflow}
      onRollbackVersion={handleRollbackVersion}
      onSelectRun={(run) => setSelectedRunId(run?.runId ?? null)}
      publishedDefinition={workflow.publishedDefinition}
      publishedInputSchema={workflow.publishedInputSchema}
      publishedVersionLabel={workflow.publishedVersionLabel}
      publishedVersion={workflow.publishedVersion}
      runsRefreshRef={runsRefreshRef}
      selectedRunId={selectedRunId}
      workflowEnabled={workflow.enabled}
      workflowId={workflow.id}
      workflowName={workflow.name}
    />
  )

  const importedIssues: api.WorkflowValidationIssue[] = importWarnings
    .filter(({ code }) => code !== 'DRAFT_VALIDATION_ISSUE')
    .map((warning) => ({
      severity: 'warning',
      code: warning.code,
      message: warning.message,
      ...(warning.nodeId
        ? { nodeId: warning.nodeId }
        : warning.code.startsWith('TRIGGER_')
          ? { nodeId: canvas.nodes.find((node) => node.kind === 'start')?.id }
          : {}),
    }))

  return (
    <div className='flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-background'>
      <ReactFlowProvider>
        <WorkflowToolbar
          autoSaveStatus={autoSaveStatus}
          hasUnpublishedChanges={workflow.hasUnpublishedChanges}
          initialTestRunId={testRunId}
          publishedSnapshot={workflow.publishedSnapshot}
          isExporting={exporting}
          isPublishing={publishing}
          isSaving={saving}
          lastSavedAt={lastSavedAt}
          onBackToList={() => void navigate({ to: '/workflows' })}
          onDelete={() => void handleDeleteWorkflow()}
          onDuplicate={() => void handleDuplicateWorkflow()}
          onExport={() => void handleExportWorkflow()}
          onOpenPanel={() => setMobilePanelOpen(true)}
          onOpenGuide={() => setGuideOpen(true)}
          onPublish={(options) => void handlePublish(options)}
          onRun={handleRun}
          onSave={() => void handleSave()}
          onSwitchWorkflow={(nextId) =>
            void navigate({
              to: '/workflows/$workflowId',
              params: { workflowId: nextId },
            })
          }
          onTestRun={handleTestRun}
          onValidate={() =>
            importWarnings.length
              ? setValidationOpen(true)
              : void runValidation(true)
          }
          publishedVersion={workflow.publishedVersion}
          publishedVersionLabel={workflow.publishedVersionLabel}
          publishedInputSchema={workflow.publishedInputSchema}
          validationSummary={(() => {
            const activeValidation = validationResult ?? liveValidation
            const errors = activeValidation.issues.filter(
              (issue) => issue.severity === 'error'
            ).length
            const warnings =
              activeValidation.issues.filter(
                (issue) => issue.severity === 'warning'
              ).length + importedIssues.length
            return errors > 0 || warnings > 0 ? { errors, warnings } : null
          })()}
          workflowId={workflow.id}
          workflowName={workflow.name}
          workflows={workflows}
        />

        <div className='relative flex min-h-0 flex-1 overflow-hidden'>
          {isDesktopPanel ? (
            <ResizablePanelGroup orientation='horizontal'>
              <ResizablePanel minSize='45%'>
                <div className='relative h-full w-full'>
                  <div className='absolute inset-0'>
                    <WorkflowCanvas nodeId={nodeId} />
                  </div>
                  <WorkflowEditorGuide
                    onClose={() => setGuideOpen(false)}
                    onFocusTarget={(target) => {
                      const targetNode = canvas.nodes.find((node) => {
                        return target === 'agent'
                          ? node.kind === 'agent'
                          : node.kind === target
                      })
                      if (targetNode) focusNode(targetNode.id)
                    }}
                    open={guideOpen}
                  />
                </div>
              </ResizablePanel>
              <ResizableHandle withHandle />
              <ResizablePanel
                defaultSize={readSavedPanelSize()}
                maxSize='55%'
                minSize='320px'
                onResize={(size) => {
                  if (size.inPixels >= 320 && size.inPixels <= 760) {
                    try {
                      localStorage.setItem(
                        EDITOR_PANEL_SIZE_KEY,
                        `${Math.round(size.inPixels)}px`
                      )
                    } catch {
                      // ignore storage errors
                    }
                  }
                }}
              >
                <aside className='flex h-full w-full flex-col bg-background'>
                  {configPanel}
                </aside>
              </ResizablePanel>
            </ResizablePanelGroup>
          ) : (
            <>
              <div className='relative min-w-0 flex-1'>
                <div className='absolute inset-0'>
                  <WorkflowCanvas nodeId={nodeId} />
                </div>
                <WorkflowEditorGuide
                  onClose={() => setGuideOpen(false)}
                  onFocusTarget={(target) => {
                    const targetNode = canvas.nodes.find((node) => {
                      return target === 'agent'
                        ? node.kind === 'agent'
                        : node.kind === target
                    })
                    if (!targetNode) return
                    focusNode(targetNode.id)
                    setMobilePanelOpen(true)
                  }}
                  open={guideOpen}
                />
              </div>
              <Sheet onOpenChange={setMobilePanelOpen} open={mobilePanelOpen}>
                <SheetContent
                  className='w-full gap-0 p-0 sm:max-w-md'
                  side='right'
                >
                  <SheetHeader className='sr-only'>
                    <SheetTitle>流程配置</SheetTitle>
                    <SheetDescription>
                      查看并编辑节点属性、运行记录与版本
                    </SheetDescription>
                  </SheetHeader>
                  <div className='min-h-0 flex-1'>{configPanel}</div>
                </SheetContent>
              </Sheet>
            </>
          )}
        </div>
      </ReactFlowProvider>

      <ValidationIssuesDialog
        loading={validating}
        additionalIssues={importedIssues}
        onLocateIssue={() => {
          setActiveTab('properties')
          if (!isDesktopPanel) setMobilePanelOpen(true)
        }}
        onOpenChange={setValidationOpen}
        onRevalidate={() => void runValidation(true)}
        open={validationOpen}
        result={validationResult ?? liveValidation}
      />
    </div>
  )
}
