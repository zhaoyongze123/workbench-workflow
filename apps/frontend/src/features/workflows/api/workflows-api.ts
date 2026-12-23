import type {
  ConductorTaskDef,
  ConductorWorkflowDef,
  EditorCanvasDocument,
  JsonValue,
  WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts'

export interface WorkflowSummary {
  id: string
  name: string
  draftRevision: number
  publishedVersion: number | null
  updatedAt: string
}

export interface WorkflowDraftResponse {
  id: string
  name: string
  canvas: EditorCanvasDocument
  business: WorkbenchBusinessConfig
  draftRevision: number
  publishedVersion: number | null
  publishedDefinition: ConductorWorkflowDef | null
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
}

export interface RunView {
  runId: string
  workflowId: string
  workflowVersion: number
  kind: 'production' | 'test'
  testNodeId: string | null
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

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly issues: string[] = []
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  })
  const text = await response.text()
  let payload: unknown = undefined
  if (text.length > 0) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = text
    }
  }
  if (!response.ok) {
    const record =
      payload !== null && typeof payload === 'object'
        ? (payload as Record<string, unknown>)
        : {}
    const baseMessage =
      typeof record.message === 'string'
        ? record.message
        : `请求失败 (HTTP ${response.status})`
    const rawIssues = Array.isArray(record.issues)
      ? record.issues.filter((item): item is string => typeof item === 'string')
      : []
    throw new ApiError(baseMessage, response.status, rawIssues)
  }
  return payload as T
}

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
