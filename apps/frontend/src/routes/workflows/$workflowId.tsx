import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { AuthenticatedLayout } from '@/components/layout/authenticated-layout'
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
  const [state, setState] = useState<{
    workflowId: string
    data: {
      workflow: api.WorkflowDraftResponse
      workflows: api.WorkflowSummary[]
    } | null
    error: string | null
  } | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [workflow, workflows] = await Promise.all([
          api.getWorkflow(workflowId),
          api.listWorkflows(),
        ])
        if (!cancelled) {
          setState({ workflowId, data: { workflow, workflows }, error: null })
        }
      } catch (err) {
        if (!cancelled) {
          setState({
            workflowId,
            data: null,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [workflowId])

  const activeState = state?.workflowId === workflowId ? state : null
  const error = activeState?.error ?? null
  const data = activeState?.data ?? null

  if (error) {
    return (
      <AuthenticatedLayout defaultSidebarOpen={false} fixedViewport>
        <div className='flex flex-1 flex-col items-center justify-center gap-3 p-6'>
          <p className='text-sm text-destructive'>加载失败：{error}</p>
          <Button
            onClick={() => void navigate({ to: '/workflows' })}
            size='sm'
            variant='outline'
          >
            返回流程中心
          </Button>
        </div>
      </AuthenticatedLayout>
    )
  }

  if (!data) {
    return (
      <AuthenticatedLayout defaultSidebarOpen={false} fixedViewport>
        <div className='flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground'>
          <Spinner />
          <span>加载中…</span>
        </div>
      </AuthenticatedLayout>
    )
  }

  return (
    <AuthenticatedLayout defaultSidebarOpen={false} fixedViewport hideHeader>
      <WorkflowEditorProvider
        initialBusiness={data.workflow.business}
        initialCanvas={data.workflow.canvas}
        key={data.workflow.id}
        workflowId={data.workflow.id}
      >
        <WorkflowEditorWorkspace
          initialWorkflow={data.workflow}
          workflows={data.workflows}
        />
      </WorkflowEditorProvider>
    </AuthenticatedLayout>
  )
}
