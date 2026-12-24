import { useNavigate } from '@tanstack/react-router'
import { ReactFlowProvider } from '@xyflow/react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { JsonValue } from '@workbench-workflow/contracts'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import * as api from './api/workflows-api'
import { WorkflowCanvas } from './components/workflow-canvas'
import { NodeConfigPanel, type NodeConfigPanelTab } from './node-config-panel'
import {
  useWorkflowEditorStore,
  type NodeRunStatus,
} from './store/workflow-editor-store'
import { ValidationIssuesDialog } from './validation-issues-dialog'
import { WorkflowToolbar } from './workflow-toolbar'

function formatError(error: unknown): string {
  if (error instanceof api.ApiError) {
    return error.issues.length > 0
      ? `${error.message}：${error.issues.join('；')}`
      : error.message
  }
  return error instanceof Error ? error.message : String(error)
}

interface WorkflowEditorWorkspaceProps {
  initialWorkflow: api.WorkflowDraftResponse
  workflows: api.WorkflowSummary[]
}

/**
 * 正式工作流编辑器工作区：画布 + 工具栏 + 属性面板（属性/运行记录/版本/定义）。
 * 草稿保存、发布、真实运行、草稿测试与版本回滚全部走后端 API；不伪造执行或定义。
 */
export function WorkflowEditorWorkspace({
  initialWorkflow,
  workflows,
}: WorkflowEditorWorkspaceProps) {
  const navigate = useNavigate()
  const [workflow, setWorkflow] = useState(initialWorkflow)
  const [activeTab, setActiveTab] = useState<NodeConfigPanelTab>('properties')
  const [saving, setSaving] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [activeRunId, setActiveRunId] = useState<string | null>(null)
  const [validationResult, setValidationResult] =
    useState<api.WorkflowValidationResponse | null>(null)
  const [validationOpen, setValidationOpen] = useState(false)
  const [validating, setValidating] = useState(false)
  const [isDesktopPanel, setIsDesktopPanel] = useState(() =>
    window.matchMedia('(min-width: 768px)').matches
  )
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false)
  const runsRefreshRef = useRef<(() => Promise<void>) | null>(null)

  useEffect(() => {
    const query = window.matchMedia('(min-width: 768px)')
    const handleChange = () => {
      setIsDesktopPanel(query.matches)
      if (query.matches) setMobilePanelOpen(false)
    }
    query.addEventListener('change', handleChange)
    return () => query.removeEventListener('change', handleChange)
  }, [])
  const { canvas, business, dirty, markSaved, setNodeRunStatuses } =
    useWorkflowEditorStore()

  // 草稿变化后上一次校验结果失效，避免展示过期问题
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setValidationResult(null)
    setValidationOpen(false)
  }, [canvas, business])

  const handleSave = async (): Promise<boolean> => {
    setSaving(true)
    try {
      const saved = await api.saveWorkflowDraft(workflow.id, {
        canvas,
        business,
      })
      setWorkflow((prev) => ({
        ...prev,
        draftRevision: saved.draftRevision,
        updatedAt: saved.updatedAt,
      }))
      markSaved()
      toast.success('草稿已保存')
      return true
    } catch (error) {
      toast.error(`保存失败：${formatError(error)}`)
      return false
    } finally {
      setSaving(false)
    }
  }

  const runValidation = async (openDialog = true) => {
    setValidating(true)
    if (openDialog) setValidationOpen(true)
    try {
      const result = await api.validateWorkflow(workflow.id, {
        canvas,
        business,
      })
      setValidationResult(result)
      return result
    } catch (error) {
      toast.error(`校验失败：${formatError(error)}`)
      return null
    } finally {
      setValidating(false)
    }
  }

  const handlePublish = async () => {
    setPublishing(true)
    try {
      // 发布固定使用已保存草稿，未保存修改先落库，避免校验与发布内容不一致
      if (dirty) {
        const saved = await handleSave()
        if (!saved) return
      }

      const validation = await runValidation(false)
      if (!validation) return
      if (!validation.valid) {
        const errors = validation.issues.filter(
          (issue) => issue.severity === 'error'
        ).length
        setValidationOpen(true)
        toast.error(`发布前校验存在 ${errors} 个阻断问题，请先修复`)
        return
      }

      const result = await api.publishWorkflow(workflow.id)
      setWorkflow((prev) => ({
        ...prev,
        publishedVersion: result.version,
        publishedDefinition: result.workflowDef,
      }))
      setValidationOpen(false)
      toast.success(`已发布 v${result.version}（正式运行固定使用该发布版本）`)
    } catch (error) {
      toast.error(`发布失败：${formatError(error)}`)
      // 发布失败时刷新校验面板，展示可定位的问题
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
    const saved = await api.saveWorkflowDraft(workflow.id, {
      name,
      canvas,
      business,
    })
    setWorkflow((prev) => ({
      ...prev,
      name: saved.name,
      draftRevision: saved.draftRevision,
      updatedAt: saved.updatedAt,
    }))
    markSaved()
  }

  const handleRun = async (input: Record<string, JsonValue>) => {
    const started = await api.startWorkflowRun(workflow.id, input)
    setSelectedRunId(started.runId)
    setActiveRunId(started.runId)
    setActiveTab('runs')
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
    toast.success(
      options?.nodeId
        ? `已启动节点「${options.nodeId}」单节点测试（使用当前草稿快照）`
        : '已启动草稿流程测试（使用当前草稿快照）'
    )
  }

  const handleRollbackVersion = async (version: number) => {
    try {
      const result = await api.rollbackWorkflowVersion(workflow.id, version)
      setWorkflow((prev) => ({
        ...prev,
        publishedVersion: result.version,
        publishedDefinition: result.workflowDef,
      }))
      toast.success(
        `已切换到发布版本 v${result.version}；当前草稿未被修改`
      )
    } catch (error) {
      toast.error(`回滚失败：${formatError(error)}`)
      throw error
    }
  }

  // 轮询当前运行的真实 Conductor 状态，同步到画布节点状态徽标
  useEffect(() => {
    if (!activeRunId) return
    let cancelled = false
    let timer: number | undefined
    const poll = async () => {
      try {
        const run = await api.getWorkflowRun(activeRunId)
        if (cancelled) return
        const statuses: Record<string, NodeRunStatus> = {}
        for (const task of run.tasks) {
          if (!task.referenceTaskName) continue
          // Conductor 循环轮次任务命名为 `<ref>__<iteration>`，回显时归一到画布节点 id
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
          // 同一节点多轮次时，错误优先于运行中，运行中优先于成功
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
        setNodeRunStatuses(statuses)
        if (['COMPLETED', 'FAILED', 'TERMINATED'].includes(run.status)) {
          setActiveRunId(null)
          const prefix = run.kind === 'test' ? '草稿测试' : '工作流运行'
          if (run.status === 'COMPLETED') {
            toast.success(`${prefix}完成`)
          } else {
            toast.error(
              `${prefix}失败：${run.reasonForIncompletion ?? run.status}`
            )
          }
          void runsRefreshRef.current?.()
          return
        }
        timer = window.setTimeout(() => void poll(), 800)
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
  }, [activeRunId, setNodeRunStatuses])

  const configPanel = (
    <NodeConfigPanel
      activeTab={activeTab}
      onActiveTabChange={setActiveTab}
      onRenameWorkflow={handleRenameWorkflow}
      onRollbackVersion={handleRollbackVersion}
      onSelectRun={(run) => setSelectedRunId(run?.runId ?? null)}
      publishedDefinition={workflow.publishedDefinition}
      publishedVersion={workflow.publishedVersion}
      runsRefreshRef={runsRefreshRef}
      selectedRunId={selectedRunId}
      workflowId={workflow.id}
      workflowEnabled={workflow.enabled}
      workflowName={workflow.name}
    />
  )

  return (
    <div className='bg-background flex h-svh w-full overflow-hidden'>
      <div className='relative min-w-0 flex-1'>
        <ReactFlowProvider>
          <div className='absolute inset-0'>
            <WorkflowCanvas />
          </div>
          <WorkflowToolbar
            isPublishing={publishing}
            isSaving={saving}
            onBackToList={() => void navigate({ to: '/workflows' })}
            onOpenPanel={() => setMobilePanelOpen(true)}
            onPublish={() => void handlePublish()}
            onRun={handleRun}
            onSave={() => void handleSave()}
            onSwitchWorkflow={(nextId) =>
              void navigate({
                to: '/workflows/$workflowId',
                params: { workflowId: nextId },
              })
            }
            onTestRun={handleTestRun}
            onValidate={() => void runValidation(true)}
            publishedVersion={workflow.publishedVersion}
            validationSummary={
              validationResult
                ? {
                    errors: validationResult.issues.filter(
                      (issue) => issue.severity === 'error'
                    ).length,
                    warnings: validationResult.issues.filter(
                      (issue) => issue.severity === 'warning'
                    ).length,
                  }
                : null
            }
            workflowId={workflow.id}
            workflowName={workflow.name}
            workflows={workflows}
          />
        </ReactFlowProvider>
      </div>
      {isDesktopPanel ? (
        <aside className='bg-background flex w-[380px] shrink-0 flex-col border-l xl:w-[420px]'>
          {configPanel}
        </aside>
      ) : (
        <Sheet onOpenChange={setMobilePanelOpen} open={mobilePanelOpen}>
          <SheetContent className='w-full gap-0 p-0 sm:max-w-md' side='right'>
            <SheetHeader className='sr-only'>
              <SheetTitle>流程配置</SheetTitle>
              <SheetDescription>
                查看并编辑节点属性、运行记录、版本和定义
              </SheetDescription>
            </SheetHeader>
            <div className='min-h-0 flex-1'>{configPanel}</div>
          </SheetContent>
        </Sheet>
      )}

      <ValidationIssuesDialog
        loading={validating}
        onOpenChange={setValidationOpen}
        onRevalidate={() => void runValidation(true)}
        open={validationOpen}
        result={validationResult}
      />
    </div>
  )
}
