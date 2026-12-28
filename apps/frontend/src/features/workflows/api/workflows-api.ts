import type {
  ConductorTaskDef,
  ConductorWorkflowDef,
  EditorCanvasDocument,
  JsonValue,
  SchemaField,
  WorkbenchBusinessConfig,
  WorkflowExportDocument,
  WorkflowImportPayload,
  WorkflowImportWarning,
} from '@workbench-workflow/contracts'
import { ApiError, apiRequest } from '@/lib/api-client'

export { ApiError }

export interface WorkflowSummary {
  id: string
  name: string
  draftRevision: number
  publishedVersion: number | null
  publishedVersionLabel?: string | null
  hasUnpublishedChanges?: boolean
  enabled: boolean
  concurrencyPolicy: 'allow' | 'reject'
  updatedAt: string
  nodeCount?: number
  agentCount?: number
  nodePreview?: string[]
  triggerCount?: number
  lastProductionRun?: {
    runId: string
    status: string | null
    createdAt: string
  } | null
}

export interface WorkbenchAgentSummary {
  code: string
  name: string
  role: string
  description: string
}

export interface WorkflowDraftResponse {
  id: string
  name: string
  canvas: EditorCanvasDocument
  business: WorkbenchBusinessConfig
  draftRevision: number
  publishedVersion: number | null
  publishedVersionLabel?: string | null
  hasUnpublishedChanges: boolean
  publishedInputSchema: SchemaField[] | null
  publishedDefinition: ConductorWorkflowDef | null
  publishedSnapshot?: {
    canvas: EditorCanvasDocument
    business: WorkbenchBusinessConfig
  } | null
  enabled: boolean
  concurrencyPolicy: 'allow' | 'reject'
  updatedAt: string
}

export interface PublishResponse {
  version: number
  versionLabel: string
  workflowDef: ConductorWorkflowDef
  taskDef: ConductorTaskDef
  publishedInputSchema: SchemaField[] | null
  hasUnpublishedChanges: boolean
  publishedSnapshot: NonNullable<WorkflowDraftResponse['publishedSnapshot']>
}

export interface PublishWorkflowOptions {
  versionLabel?: string
  bump?: 'patch' | 'minor' | 'major'
  releaseNotes?: string
}

export function formatWorkflowVersion(
  version: number | null | undefined,
  versionLabel?: string | null
): string {
  const trimmed = versionLabel?.trim()
  if (trimmed) return `v${trimmed}`
  if (typeof version === 'number' && version > 0) {
    return `v1.0.${Math.max(0, version - 1)}`
  }
  return '草稿'
}

export function bumpSemverLabel(
  baseLabel: string | null | undefined,
  bump: 'patch' | 'minor' | 'major' = 'patch'
): string {
  const trimmed = baseLabel?.trim()
  if (!trimmed || !/^\d+\.\d+\.\d+$/.test(trimmed)) {
    return '1.0.0'
  }
  const [major, minor, patch] = trimmed.split('.').map(Number)
  if (bump === 'major') return `${major + 1}.0.0`
  if (bump === 'minor') return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

export interface StartRunResponse {
  runId: string
  workflowId: string
  workflowVersion: number
  conductorWorkflowId: string
}

export interface StartTestRunResponse extends StartRunResponse {
  kind: 'test'
  testNodeId: string | null
}

export interface WorkflowValidationIssue {
  severity: 'error' | 'warning'
  code: string
  message: string
  nodeId?: string
  edgeId?: string
}

export interface WorkflowValidationResponse {
  valid: boolean
  issues: WorkflowValidationIssue[]
}

export interface WorkflowVersionSummary {
  version: number
  versionLabel?: string
  releaseNotes?: string | null
  workflowDef: ConductorWorkflowDef
  createdAt: string
  isCurrent: boolean
}

export interface RunTaskView {
  taskId: string | null
  referenceTaskName: string | null
  taskType: string | null
  taskDefName: string | null
  status: string | null
  inputData: Record<string, unknown>
  outputData: Record<string, unknown> | null
  reasonForIncompletion: string | null
  iteration: number | null
  startTime: number | null
  endTime: number | null
  scheduledTime: number | null
  pollCount: number | null
  retryCount: number | null
  workerId: string | null
  workflowInstanceId: string | null
}

export interface AgentHumanInterventionSummary {
  id: string
  nodeId: string
  agentCode: string
  conversationId: string | null
  round: number
  question: string
  options: Array<{ label: string; value: string; description?: string }>
  allowCustomInput: boolean
  inputPlaceholder: string | null
  status: 'pending' | 'resuming' | 'resolved' | 'cancelled' | 'failed'
  createdAt?: string
}

export interface RunView {
  runId: string
  workflowId: string
  workflowName: string | null
  workflowVersion: number
  definitionSnapshot?: {
    canvas: EditorCanvasDocument
    business: WorkbenchBusinessConfig
  } | null
  versionLabel?: string | null
  kind: 'production' | 'test'
  testNodeId: string | null
  source: string
  triggerId: string | null
  conductorWorkflowId: string
  status: string
  input: Record<string, JsonValue>
  businessIdentifier?: string | null
  output: Record<string, JsonValue> | null
  reasonForIncompletion: string | null
  startTime: number | null
  endTime: number | null
  createdAt: string
  tasks: RunTaskView[]
  pendingIntervention?: AgentHumanInterventionSummary | null
}

const request = apiRequest

export function listWorkflows(): Promise<WorkflowSummary[]> {
  return request<WorkflowSummary[]>('/api/workflows')
}

export function createWorkflow(payload: {
  name: string
  canvas: EditorCanvasDocument
  business: WorkbenchBusinessConfig
}): Promise<WorkflowDraftResponse> {
  return request<WorkflowDraftResponse>('/api/workflows', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function getWorkflow(id: string): Promise<WorkflowDraftResponse> {
  return request<WorkflowDraftResponse>(`/api/workflows/${id}`)
}

export interface WorkflowImportResponse {
  workflow: WorkflowDraftResponse
  triggers: Array<{
    id: string
    name: string
    type: 'manual' | 'schedule' | 'webhook'
    enabled: boolean
  }>
  warnings: WorkflowImportWarning[]
  validation: WorkflowValidationResponse
}

export const workflowImportWarningsKey = (workflowId: string) =>
  ['workflow-import-warnings', workflowId] as const

export function deleteWorkflow(id: string): Promise<void> {
  return request<void>(`/api/workflows/${id}`, { method: 'DELETE' })
}

export function exportWorkflowDefinition(
  id: string
): Promise<WorkflowExportDocument> {
  return request<WorkflowExportDocument>(`/api/workflows/${id}/export`)
}

export function importWorkflowDefinition(
  payload: WorkflowImportPayload
): Promise<WorkflowImportResponse> {
  return request<WorkflowImportResponse>('/api/workflows/import', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function listAgents(): Promise<WorkbenchAgentSummary[]> {
  return request<WorkbenchAgentSummary[]>('/api/agents')
}

export interface AgentReferenceView {
  agentCode: string
  workflowId: string
  workflowName: string
  nodeId: string
  nodeLabel: string
  source: 'draft' | 'published'
  version: number | null
  versionLabel: string | null
  workflowEnabled: boolean
}

export interface AgentReferencesResponse {
  agentCode: string | null
  ownerScope: 'current-user' | 'unowned'
  references: AgentReferenceView[]
}

export function listAgentReferences(
  agentCode?: string
): Promise<AgentReferencesResponse> {
  const query = agentCode ? `?agentCode=${encodeURIComponent(agentCode)}` : ''
  return request<AgentReferencesResponse>(`/api/agents/references${query}`)
}

export function saveWorkflowDraft(
  id: string,
  payload: {
    name?: string
    expectedDraftRevision: number
    canvas: EditorCanvasDocument
    business: WorkbenchBusinessConfig
  }
): Promise<WorkflowDraftResponse> {
  return request<WorkflowDraftResponse>(`/api/workflows/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
}

export function validateWorkflow(
  id: string,
  payload?: {
    canvas: EditorCanvasDocument
    business: WorkbenchBusinessConfig
  }
): Promise<WorkflowValidationResponse> {
  return request<WorkflowValidationResponse>(`/api/workflows/${id}/validate`, {
    method: 'POST',
    body: JSON.stringify(payload ?? {}),
  })
}

export function publishWorkflow(
  id: string,
  expectedDraftRevision: number,
  options?: PublishWorkflowOptions
): Promise<PublishResponse> {
  return request<PublishResponse>(`/api/workflows/${id}/publish`, {
    method: 'POST',
    body: JSON.stringify({ ...options, expectedDraftRevision }),
  })
}

export function updateWorkflowSettings(
  id: string,
  payload: { enabled?: boolean; concurrencyPolicy?: 'allow' | 'reject' }
): Promise<WorkflowDraftResponse> {
  return request<WorkflowDraftResponse>(`/api/workflows/${id}/settings`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
}

export function listWorkflowVersions(
  id: string
): Promise<WorkflowVersionSummary[]> {
  return request<WorkflowVersionSummary[]>(`/api/workflows/${id}/versions`)
}

export function rollbackWorkflowVersion(
  id: string,
  version: number
): Promise<{
  version: number
  versionLabel?: string
  workflowDef: ConductorWorkflowDef
  publishedInputSchema: SchemaField[] | null
  hasUnpublishedChanges: boolean
  publishedSnapshot: NonNullable<WorkflowDraftResponse['publishedSnapshot']>
}> {
  return request<{
    version: number
    versionLabel?: string
    workflowDef: ConductorWorkflowDef
    publishedInputSchema: SchemaField[] | null
    hasUnpublishedChanges: boolean
    publishedSnapshot: NonNullable<WorkflowDraftResponse['publishedSnapshot']>
  }>(`/api/workflows/${id}/versions/${version}/rollback`, { method: 'POST' })
}

export function startWorkflowRun(
  workflowId: string,
  input: Record<string, JsonValue>,
  expectedVersion: number
): Promise<StartRunResponse> {
  return request<StartRunResponse>(`/api/workflows/${workflowId}/runs`, {
    method: 'POST',
    body: JSON.stringify({ input, expectedVersion }),
  })
}

export function startDraftTestRun(
  workflowId: string,
  payload: {
    input: Record<string, JsonValue>
    nodeId?: string
    canvas: EditorCanvasDocument
    business: WorkbenchBusinessConfig
  }
): Promise<StartTestRunResponse> {
  return request<StartTestRunResponse>(
    `/api/workflows/${workflowId}/test-runs`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  )
}

export function getWorkflowRun(runId: string): Promise<RunView> {
  return request<RunView>(`/api/runs/${runId}`)
}

export function completeHumanTask(
  runId: string,
  taskId: string,
  output: Record<string, unknown>
): Promise<RunView> {
  return request<RunView>(`/api/runs/${runId}/human-tasks/${taskId}/complete`, {
    method: 'POST',
    body: JSON.stringify({ output }),
  })
}

export function listWorkflowRuns(workflowId: string): Promise<RunView[]> {
  return request<RunView[]>(`/api/workflows/${workflowId}/runs`)
}

export type WorkflowRunInputHistoryItem = Pick<
  RunView,
  'runId' | 'kind' | 'input' | 'businessIdentifier' | 'createdAt'
>

export function listWorkflowRunInputHistory(
  workflowId: string
): Promise<WorkflowRunInputHistoryItem[]> {
  return request<WorkflowRunInputHistoryItem[]>(
    `/api/workflows/${workflowId}/test-input-history`
  )
}

export interface InboxNotificationListItem {
  id: string
  kind?: 'run_failed' | 'human_intervention'
  interventionId?: string | null
  intervention?: AgentHumanInterventionSummary | null
  workflowId: string
  workflowName: string
  runId: string
  workflowVersion: number
  businessIdentifier: string | null
  notificationId: string | null
  completionMode: 'shared' | 'individual'
  status: 'sent' | 'completed' | 'expired' | 'uncertain' | 'failed'
  recipientUsers: string[]
  lastError: string | null
  failureReason?: string | null
  engineStatus: string | null
  title: string
  content: string
  canRetry: boolean
  canDismiss: boolean
  createdAt: string
  updatedAt: string
}

export interface InboxNotificationsResponse {
  items: InboxNotificationListItem[]
  pendingCount: number
}

export function listInboxNotifications(
  params: { status?: 'pending' | 'all'; limit?: number } = {}
): Promise<InboxNotificationsResponse> {
  const query = new URLSearchParams()
  if (params.status) query.set('status', params.status)
  if (params.limit !== undefined) query.set('limit', String(params.limit))
  const qs = query.toString()
  return request<InboxNotificationsResponse>(
    `/api/notifications${qs ? `?${qs}` : ''}`
  )
}

export function dismissInboxNotification(
  recordId: string
): Promise<{ dismissed: boolean; status: 'expired' }> {
  return request<{ dismissed: boolean; status: 'expired' }>(
    `/api/notifications/${encodeURIComponent(recordId)}/dismiss`,
    { method: 'POST' }
  )
}

export function retryRunFromInbox(
  runId: string
): Promise<{ runId: string; status?: string }> {
  return request<{ runId: string; status?: string }>(
    `/api/runs/${encodeURIComponent(runId)}/retry`,
    { method: 'POST' }
  )
}

export function reconcileInboxNotification(
  runId: string,
  recordId: string
): Promise<{ reconciled: boolean; status?: string; message?: string }> {
  return request<{ reconciled: boolean; status?: string; message?: string }>(
    `/api/runs/${encodeURIComponent(runId)}/notifications/${encodeURIComponent(recordId)}/reconcile`,
    { method: 'POST' }
  )
}

export function respondToIntervention(
  interventionId: string,
  body: {
    action: 'reply' | 'terminate'
    selectedOption?: string
    customInput?: string
  }
): Promise<{ success: boolean; message: string }> {
  return request<{ success: boolean; message: string }>(
    `/api/interventions/${encodeURIComponent(interventionId)}/respond`,
    { method: 'POST', body: JSON.stringify(body) }
  )
}
