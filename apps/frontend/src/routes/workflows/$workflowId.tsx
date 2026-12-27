import { z } from 'zod'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { AuthenticatedLayout } from '@/components/layout/authenticated-layout'
import {
  useWorkflowDetailQuery,
  useWorkflowsQuery,
} from '@/features/operations/queries'
import { WorkflowEditorProvider } from '@/features/workflows/store/workflow-editor-store'
import { WorkflowEditorWorkspace } from '@/features/workflows/workflow-editor-workspace'

export const Route = createFileRoute('/workflows/$workflowId')({
  validateSearch: z.object({
    nodeId: z.string().optional(),
    testRunId: z.string().uuid().optional().catch(undefined),
  }),
  component: WorkflowEditorRoute,
})

function WorkflowEditorRoute() {
  const { workflowId } = Route.useParams()
  const { nodeId, testRunId } = Route.useSearch()
  const navigate = useNavigate()
  const workflowQuery = useWorkflowDetailQuery(workflowId)
  const workflowsQuery = useWorkflowsQuery()

  if (workflowQuery.isError && !workflowQuery.data) {
    const message =
      workflowQuery.error instanceof Error
        ? workflowQuery.error.message
        : String(workflowQuery.error)
    return (
      <AuthenticatedLayout defaultSidebarOpen={false} fixedViewport>
        <div className='flex flex-1 flex-col items-center justify-center gap-3 p-6'>
          <p className='text-sm text-destructive'>加载失败：{message}</p>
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

  const workflow = workflowQuery.data
  if (!workflow) {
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
        initialBusiness={workflow.business}
        initialCanvas={workflow.canvas}
        key={workflow.id}
        workflowId={workflow.id}
      >
        <WorkflowEditorWorkspace
          initialWorkflow={workflow}
          nodeId={nodeId}
          testRunId={testRunId}
          workflows={workflowsQuery.data ?? []}
        />
      </WorkflowEditorProvider>
    </AuthenticatedLayout>
  )
}
