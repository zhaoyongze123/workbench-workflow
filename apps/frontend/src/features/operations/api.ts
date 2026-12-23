import type { SchemaField } from '@workbench-workflow/contracts'
import { apiRequest } from '@/lib/api-client'
import type { RunView } from '@/features/workflows/api/workflows-api'

export interface DashboardSummary {
  workflows: { total: number; published: number; enabled: number }
  runs: {
    total: number
    last24h: number
    production: number
    test: number
    recentWindowTotal: number
    running: number
    completed: number
    failed: number
    paused: number
  }
  humanTasks: { pending: number }
  triggers: { total: number; enabled: number }
  capabilities: { total: number; enabled: number }
  shares: { total: number; active: number }
  dailyRuns: Array<{ date: string; count: number }>
  recentRuns: Array<{
    runId: string
    workflowId: string
    workflowName: string | null
    workflowVersion: number
    kind: 'production' | 'test'
    source: string
    status: string
    createdAt: string
    startTime: number | null
    endTime: number | null
    taskCount: number
    pendingHumanTasks: number
  }>
}

export interface RunListResponse {
  items: RunView[]
  total: number
  limit: number
  offset: number
}

export interface GlobalRunFilters {
  workflowId?: string
  status?: string
  kind?: string
  source?: string
  from?: string
  to?: string
  limit?: number
  offset?: number
}

export function getDashboard(): Promise<DashboardSummary> {
  return apiRequest<DashboardSummary>('/api/dashboard')
}

export function listGlobalRuns(
  filters: GlobalRunFilters = {}
): Promise<RunListResponse> {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== null && value !== '') {
      params.set(key, String(value))
    }
  }
  const query = params.toString()
  return apiRequest<RunListResponse>(
    `/api/runs${query ? `?${query}` : ''}`
  )
}

export function controlRun(
  runId: string,
  action: 'cancel' | 'pause' | 'resume' | 'retry',
  payload?: Record<string, unknown>
): Promise<RunView> {
  return apiRequest<RunView>(`/api/runs/${runId}/${action}`, {
    method: 'POST',
    body: JSON.stringify(payload ?? {}),
  })
}

export function rerunRun(runId: string): Promise<{
  runId: string
  workflowId: string
  workflowVersion: number
  conductorWorkflowId: string
}> {
  return apiRequest(`/api/runs/${runId}/rerun`, {
    method: 'POST',
  })
}

export function getRunEvents(runId: string): Promise<
  Array<{
    type: string
    timestamp: number
    taskId: string | null
    taskName: string | null
    taskType: string | null
    message: string
  }>
> {
  return apiRequest(`/api/runs/${runId}/events`)
}

export interface HumanTaskView {
  runId: string
  workflowId: string
  workflowName: string | null
  runStatus: string
  runKind: 'production' | 'test'
  workflowVersion: number
  taskId: string
  referenceTaskName: string | null
  nodeId: string | null
  title: string
  description: string
  assigneeRoles: string[]
  outputSchema: SchemaField[]
  status: string
  inputData: Record<string, unknown>
  outputData: Record<string, unknown> | null
  iteration: number | null
  startTime: number | null
  endTime: number | null
  createdAt: string
}

export function listHumanTasks(status: 'pending' | 'all' = 'pending'): Promise<
  HumanTaskView[]
> {
  return apiRequest<HumanTaskView[]>(`/api/human-tasks?status=${status}`)
}

export interface TriggerView {
  id: string
  workflowId: string
  workflowName: string | null
  name: string
  type: 'manual' | 'schedule' | 'webhook'
  config: Record<string, unknown>
  enabled: boolean
  createdAt: string
  updatedAt: string
}

export interface TriggerRecordView {
  id: string
  workflowId: string
  workflowName: string | null
  triggerId: string | null
  triggerName: string | null
  runId: string | null
  source: string
  status: 'accepted' | 'rejected'
  reason: string | null
  input: Record<string, unknown> | null
  createdAt: string
}

export function listTriggers(workflowId?: string): Promise<TriggerView[]> {
  const query = workflowId ? `?workflowId=${encodeURIComponent(workflowId)}` : ''
  return apiRequest<TriggerView[]>(`/api/triggers${query}`)
}

export function createTrigger(
  workflowId: string,
  payload: {
    name: string
    type: 'manual' | 'schedule' | 'webhook'
    config: Record<string, unknown>
    enabled?: boolean
  }
): Promise<TriggerView> {
  return apiRequest<TriggerView>(`/api/workflows/${workflowId}/triggers`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function updateTrigger(
  triggerId: string,
  payload: {
    name?: string
    config?: Record<string, unknown>
    enabled?: boolean
  }
): Promise<TriggerView> {
  return apiRequest<TriggerView>(`/api/triggers/${triggerId}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
}

export function setTriggerEnabled(
  triggerId: string,
  enabled: boolean
): Promise<TriggerView> {
  return apiRequest<TriggerView>(
    `/api/triggers/${triggerId}/${enabled ? 'enable' : 'disable'}`,
    { method: 'POST' }
  )
}

export function deleteTrigger(triggerId: string): Promise<void> {
  return apiRequest<void>(`/api/triggers/${triggerId}`, { method: 'DELETE' })
}

export function fireTrigger(
  triggerId: string,
  input: Record<string, unknown>
): Promise<{ runId: string; workflowId: string; workflowVersion: number }> {
  return apiRequest(`/api/triggers/${triggerId}/fire`, {
    method: 'POST',
    body: JSON.stringify({ input }),
  })
}

export function listTriggerRecords(
  filters: { workflowId?: string; triggerId?: string; limit?: number } = {}
): Promise<TriggerRecordView[]> {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== null && value !== '') {
      params.set(key, String(value))
    }
  }
  const query = params.toString()
  return apiRequest<TriggerRecordView[]>(
    `/api/trigger-records${query ? `?${query}` : ''}`
  )
}

export interface ShareView {
  id: string
  workflowId: string
  workflowName: string | null
  name: string
  version: number
  token: string
  enabled: boolean
  triggerCount: number
  createdAt: string
}

export interface ShareManifest {
  inputSchema: Array<{ name: string; type: string; required?: boolean }>
  outputs: Array<{ name: string }>
}

export interface CapabilityView {
  id: string
  workflowId: string
  workflowName: string | null
  key: string
  name: string
  version: number
  enabled: boolean
  manifest: ShareManifest
  createdAt: string
  updatedAt: string
}

export interface CapabilityCompatibilityView {
  capabilityId: string
  key: string
  capabilityVersion: number
  currentVersion: number | null
  compatible: boolean
  needsUpgrade: boolean
  differences: string[]
}

export function listShares(): Promise<ShareView[]> {
  return apiRequest<ShareView[]>('/api/shares')
}

export function createShare(
  workflowId: string,
  payload: { name?: string }
): Promise<ShareView> {
  return apiRequest<ShareView>(`/api/workflows/${workflowId}/shares`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function revokeShare(shareId: string): Promise<ShareView> {
  return apiRequest<ShareView>(`/api/shares/${shareId}`, { method: 'DELETE' })
}

export function getShareByToken(token: string): Promise<{
  id: string
  name: string
  workflowName: string
  version: number
  enabled: boolean
  triggerCount: number
  manifest: ShareManifest
  createdAt: string
}> {
  return apiRequest(`/api/shares/token/${encodeURIComponent(token)}`)
}

export function importShare(
  token: string,
  payload: { name?: string }
): Promise<{
  workflow: { id: string; name: string; enabled: boolean }
  triggers: Array<{
    id: string
    name: string
    type: string
    enabled: boolean
  }>
  validation: {
    valid: boolean
    issues: Array<{ severity: string; code: string; message: string }>
  }
}> {
  return apiRequest(`/api/shares/token/${encodeURIComponent(token)}/import`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function listCapabilities(): Promise<CapabilityView[]> {
  return apiRequest<CapabilityView[]>('/api/capabilities')
}

export function openCapability(
  workflowId: string,
  payload: { key: string; name?: string }
): Promise<CapabilityView> {
  return apiRequest<CapabilityView>(
    `/api/workflows/${workflowId}/capabilities`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  )
}

export function setCapabilityEnabled(
  capabilityId: string,
  enabled: boolean
): Promise<CapabilityView> {
  return apiRequest<CapabilityView>(
    `/api/capabilities/${capabilityId}/${enabled ? 'open' : 'close'}`,
    { method: 'POST' }
  )
}

export function getCapabilityCompatibility(
  capabilityId: string
): Promise<CapabilityCompatibilityView> {
  return apiRequest<CapabilityCompatibilityView>(
    `/api/capabilities/${capabilityId}/compatibility`
  )
}

export function upgradeCapability(
  capabilityId: string
): Promise<CapabilityView> {
  return apiRequest<CapabilityView>(
    `/api/capabilities/${capabilityId}/upgrade`,
    { method: 'POST' }
  )
}
