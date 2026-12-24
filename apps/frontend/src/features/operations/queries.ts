import {
  useQuery,
  type QueryClient,
} from '@tanstack/react-query'
import {
  getWorkflow,
  getWorkflowRun,
  listAgents,
  listWorkflows,
} from '@/features/workflows/api/workflows-api'
import {
  getDashboard,
  getRunEvents,
  listCapabilities,
  listGlobalRuns,
  listHumanTasks,
  listShares,
  listTriggers,
  type GlobalRunFilters,
} from './api'
import { isActiveRunStatus } from './run-status'

export const queryKeys = {
  dashboard: ['dashboard'] as const,
  workflows: ['workflows'] as const,
  workflow: (id: string) => ['workflows', id] as const,
  agents: ['agents'] as const,
  runs: (filters: GlobalRunFilters) => ['runs', filters] as const,
  runsRoot: ['runs'] as const,
  run: (runId: string) => ['run', runId] as const,
  runEvents: (runId: string) => ['run-events', runId] as const,
  humanTasks: (status: 'pending' | 'all') => ['human-tasks', status] as const,
  humanTasksRoot: ['human-tasks'] as const,
  capabilities: ['capabilities'] as const,
  shares: ['shares'] as const,
  triggers: (workflowId?: string) => ['triggers', workflowId ?? 'all'] as const,
}

export function useDashboardQuery() {
  return useQuery({
    queryKey: queryKeys.dashboard,
    queryFn: getDashboard,
    staleTime: 10_000,
    refetchInterval: (query) => {
      const data = query.state.data
      if (data && (data.runs.running > 0 || data.humanTasks.pending > 0)) {
        return 5_000
      }
      return false
    },
  })
}

export function useWorkflowsQuery() {
  return useQuery({
    queryKey: queryKeys.workflows,
    queryFn: listWorkflows,
    staleTime: 10_000,
  })
}

export function useWorkflowDetailQuery(workflowId: string | null) {
  return useQuery({
    queryKey: queryKeys.workflow(workflowId ?? ''),
    queryFn: () => getWorkflow(workflowId!),
    enabled: Boolean(workflowId),
    staleTime: 30_000,
  })
}

export function useAgentsQuery() {
  return useQuery({
    queryKey: queryKeys.agents,
    queryFn: listAgents,
    staleTime: 5 * 60_000,
  })
}

export function useGlobalRunsQuery(filters: GlobalRunFilters) {
  return useQuery({
    queryKey: queryKeys.runs(filters),
    queryFn: () => listGlobalRuns(filters),
    staleTime: 5_000,
    refetchInterval: (query) => {
      const items = query.state.data?.items
      if (items?.some((run) => isActiveRunStatus(run.status))) {
        return 3_500
      }
      return false
    },
  })
}

export function useRunDetailQuery(runId: string | null) {
  return useQuery({
    queryKey: queryKeys.run(runId ?? ''),
    queryFn: () => getWorkflowRun(runId!),
    enabled: Boolean(runId),
    refetchInterval: (query) => {
      const status = query.state.data?.status
      return status && isActiveRunStatus(status) ? 2_500 : false
    },
  })
}

export function useRunEventsQuery(runId: string | null, active?: boolean) {
  return useQuery({
    queryKey: queryKeys.runEvents(runId ?? ''),
    queryFn: () => getRunEvents(runId!),
    enabled: Boolean(runId),
    refetchInterval: active ? 2_500 : false,
  })
}

export function useHumanTasksQuery(status: 'pending' | 'all' = 'pending') {
  return useQuery({
    queryKey: queryKeys.humanTasks(status),
    queryFn: () => listHumanTasks(status),
    staleTime: 5_000,
    refetchInterval: status === 'pending' ? 6_000 : false,
  })
}

export function useCapabilitiesQuery() {
  return useQuery({
    queryKey: queryKeys.capabilities,
    queryFn: listCapabilities,
    staleTime: 15_000,
  })
}

export function useSharesQuery() {
  return useQuery({
    queryKey: queryKeys.shares,
    queryFn: listShares,
    staleTime: 15_000,
  })
}

export function useTriggersQuery(workflowId?: string) {
  return useQuery({
    queryKey: queryKeys.triggers(workflowId),
    queryFn: () => listTriggers(workflowId),
    staleTime: 15_000,
  })
}

export async function invalidateWorkflowData(queryClient: QueryClient) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.workflows }),
    queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
  ])
}

export async function invalidateRunData(
  queryClient: QueryClient,
  runId?: string
) {
  const tasks: Array<Promise<unknown>> = [
    queryClient.invalidateQueries({ queryKey: queryKeys.runsRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.humanTasksRoot }),
    queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
    queryClient.invalidateQueries({ queryKey: queryKeys.workflows }),
  ]
  if (runId) {
    tasks.push(
      queryClient.invalidateQueries({ queryKey: queryKeys.run(runId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.runEvents(runId) })
    )
  }
  await Promise.all(tasks)
}
