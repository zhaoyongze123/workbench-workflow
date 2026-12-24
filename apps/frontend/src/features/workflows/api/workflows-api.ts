import type {
  ConductorTaskDef,
  ConductorWorkflowDef,
  EditorCanvasDocument,
  JsonValue,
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
  enabled: boolean
  concurrencyPolicy: 'allow' | 'reject'
  updatedAt: string
  nodeCount?: number
  agentCount?: number
  nodePreview?: string[]
  triggerCount?: number
  lastRunStatus?: string | null
  lastRunAt?: string | null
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
  publishedDefinition: ConductorWorkflowDef | null
  enabled: boolean
  concurrencyPolicy: 'allow' | 'reject'
  updatedAt: string
}

export interface PublishResponse {
  version: number
  workflowDef: ConductorWorkflowDef
  taskDef: ConductorTaskDef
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

export interface RunView {
  runId: string
  workflowId: string
  workflowName: string | null
  workflowVersion: number
  kind: 'production' | 'test'
  testNodeId: string | null
  source: string
  triggerId: string | null
  conductorWorkflowId: string
  status: string
  input: Record<string, JsonValue>
  output: Record<string, JsonValue> | null
  reasonForIncompletion: string | null
  startTime: number | null
  endTime: number | null
  createdAt: string
  tasks: RunTaskView[]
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

export async function listAgents(): Promise<WorkbenchAgentSummary[]> {
  try {
    return await request<WorkbenchAgentSummary[]>('/api/agents')
  } catch {
    return []
  }
}

export function saveWorkflowDraft(
  id: string,
  payload: {
    name?: string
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

export function publishWorkflow(id: string): Promise<PublishResponse> {
  return request<PublishResponse>(`/api/workflows/${id}/publish`, {
    method: 'POST',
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
): Promise<{ version: number; workflowDef: ConductorWorkflowDef }> {
  return request<{ version: number; workflowDef: ConductorWorkflowDef }>(
    `/api/workflows/${id}/versions/${version}/rollback`,
    { method: 'POST' }
  )
}

export function startWorkflowRun(
  workflowId: string,
  input: Record<string, JsonValue>
): Promise<StartRunResponse> {
  return request<StartRunResponse>(`/api/workflows/${workflowId}/runs`, {
    method: 'POST',
    body: JSON.stringify({ input }),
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
  return request<RunView>(
    `/api/runs/${runId}/human-tasks/${taskId}/complete`,
    {
      method: 'POST',
      body: JSON.stringify({ output }),
    }
  )
}

export function listWorkflowRuns(workflowId: string): Promise<RunView[]> {
  return request<RunView[]>(`/api/workflows/${workflowId}/runs`)
}
