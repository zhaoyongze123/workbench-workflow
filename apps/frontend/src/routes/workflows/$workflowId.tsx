import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import * as api from '@/features/workflows/api/workflows-api'
import { WorkflowEditorProvider } from '@/features/workflows/store/workflow-editor-store'
import { WorkflowEditorWorkspace } from '@/features/workflows/workflow-editor-workspace'

export const Route = createFileRoute('/workflows/$workflowId')({
  component: WorkflowEditorRoute,
})

function WorkflowEditorRoute() {
  const { workflowId } = Route.useParams()
  const navigate = useNavigate()
  const [data, setData] = useState<{
    workflow: api.WorkflowDraftResponse
    workflows: api.WorkflowSummary[]
  } | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setData(null)
    setError(null)
    void (async () => {
      try {
        const [workflow, workflows] = await Promise.all([
          api.getWorkflow(workflowId),
          api.listWorkflows(),
        ])
        if (!cancelled) setData({ workflow, workflows })
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err))
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [workflowId])

  if (error) {
    return (
      <div className='flex h-svh flex-col items-center justify-center gap-3 p-6'>
        <p className='text-destructive text-sm'>加载工作流失败：{error}</p>
        <Button onClick={() => void navigate({ to: '/workflows' })} variant='outline'>
          返回工作流列表
        </Button>
      </div>
    )
  }

  if (!data) {
    return (
      <div className='text-muted-foreground flex h-svh items-center justify-center gap-2 text-sm'>
        <Spinner />
        正在加载工作流编辑器…
      </div>
    )
  }

  return (
    <WorkflowEditorProvider
      initialBusiness={data.workflow.business}
      initialCanvas={data.workflow.canvas}
      key={data.workflow.id}
    >
      <WorkflowEditorWorkspace
        initialWorkflow={data.workflow}
        workflows={data.workflows}
      />
    </WorkflowEditorProvider>
  )
}
