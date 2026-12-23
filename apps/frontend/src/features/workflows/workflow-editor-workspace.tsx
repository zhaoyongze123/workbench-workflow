import { useNavigate } from '@tanstack/react-router'
import { ReactFlowProvider } from '@xyflow/react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { JsonValue } from '@workbench-workflow/contracts'
import * as api from './api/workflows-api'
import { WorkflowCanvas } from './components/workflow-canvas'
import { NodeConfigPanel, type NodeConfigPanelTab } from './node-config-panel'
import {
  useWorkflowEditorStore,
  type NodeRunStatus,
} from './store/workflow-editor-store'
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
 * 正式工作流编辑器工作区：画布 + 工具栏 + 属性面板（属性/运行记录/定义）。
 * 草稿保存、发布、真实运行与结果回显全部走后端 API；不伪造执行或定义。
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
  const runsRefreshRef = useRef<(() => Promise<void>) | null>(null)
  const { canvas, business, markSaved, setNodeRunStatuses } =
    useWorkflowEditorStore()

  const handleSave = async () => {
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
      toast.success(`草稿已保存（revision ${saved.draftRevision}）`)
    } catch (error) {
      toast.error(`保存失败：${formatError(error)}`)
    } finally {
      setSaving(false)
    }
  }

  const handlePublish = async () => {
    setPublishing(true)
    try {
      const result = await api.publishWorkflow(workflow.id)
      setWorkflow((prev) => ({
        ...prev,
        publishedVersion: result.version,
        publishedDefinition: result.workflowDef,
      }))
      toast.success(
        `已发布到 Conductor：v${result.version}（正式运行固定使用该发布版本）`
      )
    } catch (error) {
      toast.error(`发布失败：${formatError(error)}`)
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
          if (task.status === 'COMPLETED') {
            statuses[task.referenceTaskName] = 'success'
          } else if (
            task.status === 'FAILED' ||
            task.status === 'FAILED_WITH_TERMINAL_ERROR' ||
            task.status === 'TIMED_OUT' ||
            task.status === 'TERMINATED'
          ) {
            statuses[task.referenceTaskName] = 'error'
          } else if (task.status === 'IN_PROGRESS') {
            statuses[task.referenceTaskName] = 'running'
          } else {
            statuses[task.referenceTaskName] = 'pending'
          }
        }
        setNodeRunStatuses(statuses)
        if (['COMPLETED', 'FAILED', 'TERMINATED'].includes(run.status)) {
          setActiveRunId(null)
          if (run.status === 'COMPLETED') {
            toast.success('工作流运行完成')
          } else {
            toast.error(
              `工作流运行失败：${run.reasonForIncompletion ?? run.status}`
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

  return (
    <div className='bg-background flex h-svh w-full overflow-hidden'>
      <div className='relative min-w-0 flex-1'>
        <ReactFlowProvider>
          <div className='absolute inset-0'>
            <WorkflowCanvas />
          </div>
          <WorkflowToolbar
            draftRevision={workflow.draftRevision}
            isPublishing={publishing}
            isSaving={saving}
            onBackToList={() => void navigate({ to: '/workflows' })}
            onPublish={() => void handlePublish()}
            onRun={handleRun}
            onSave={() => void handleSave()}
            onSwitchWorkflow={(nextId) =>
              void navigate({
                to: '/workflows/$workflowId',
                params: { workflowId: nextId },
              })
            }
            publishedVersion={workflow.publishedVersion}
            workflowId={workflow.id}
            workflowName={workflow.name}
            workflows={workflows}
          />
        </ReactFlowProvider>
      </div>
      <aside className='bg-background flex w-[380px] shrink-0 flex-col border-l xl:w-[420px]'>
        <NodeConfigPanel
          activeTab={activeTab}
          draftRevision={workflow.draftRevision}
          onActiveTabChange={setActiveTab}
          onRenameWorkflow={handleRenameWorkflow}
          onSelectRun={(run) => setSelectedRunId(run?.runId ?? null)}
          publishedDefinition={workflow.publishedDefinition}
          publishedVersion={workflow.publishedVersion}
          runsRefreshRef={runsRefreshRef}
          selectedRunId={selectedRunId}
          workflowId={workflow.id}
          workflowName={workflow.name}
        />
      </aside>
    </div>
  )
}
