import { createFileRoute, useNavigate } from '@tanstack/react-router'
import {
  ExecutionsPage,
  type ExecutionsSearch,
} from '@/features/executions'

export const Route = createFileRoute('/_authenticated/executions')({
  validateSearch: (search: Record<string, unknown>): ExecutionsSearch => ({
    status: typeof search.status === 'string' ? search.status : undefined,
    workflowId:
      typeof search.workflowId === 'string' ? search.workflowId : undefined,
    kind: typeof search.kind === 'string' ? search.kind : undefined,
    source: typeof search.source === 'string' ? search.source : undefined,
    runId: typeof search.runId === 'string' ? search.runId : undefined,
  }),
  component: ExecutionsRoute,
})

function ExecutionsRoute() {
  const search = Route.useSearch()
  const navigate = useNavigate()
  return (
    <ExecutionsPage
      onSearchChange={(next) => {
        void navigate({ to: '/executions', search: next, replace: true })
      }}
      search={search}
    />
  )
}
