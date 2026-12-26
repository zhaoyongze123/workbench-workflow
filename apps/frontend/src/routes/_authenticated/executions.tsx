import { createFileRoute, useNavigate } from '@tanstack/react-router'
import {
  ExecutionsPage,
  type ExecutionsSearch,
} from '@/features/executions'

function parsePositiveInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 1) {
    return Math.floor(value)
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const parsed = Number(value)
    return parsed >= 1 ? parsed : undefined
  }
  return undefined
}

export const Route = createFileRoute('/_authenticated/executions')({
  validateSearch: (search: Record<string, unknown>): ExecutionsSearch => ({
    status: typeof search.status === 'string' ? search.status : undefined,
    workflowId:
      typeof search.workflowId === 'string' ? search.workflowId : undefined,
    kind: typeof search.kind === 'string' ? search.kind : undefined,
    source: typeof search.source === 'string' ? search.source : undefined,
    from: typeof search.from === 'string' ? search.from : undefined,
    to: typeof search.to === 'string' ? search.to : undefined,
    keyword: typeof search.keyword === 'string' ? search.keyword : undefined,
    runId: typeof search.runId === 'string' ? search.runId : undefined,
    page: parsePositiveInt(search.page),
    pageSize: parsePositiveInt(search.pageSize),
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
