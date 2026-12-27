import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import {
  businessConfigSchema,
  editorCanvasDocumentSchema,
  jsonValueSchema,
  type EditorCanvasDocument,
  type JsonValue,
  type SchemaField,
  type WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts';
import type {
  WorkflowRunKind,
  WorkflowRunSource,
} from '../common/database/schema.js';
import type { WorkbenchUserIdentity } from '../integrations/workbench/workbench.port.js';

export const runIdSchema = z.string().uuid();

export const startRunSchema = z
  .object({
    expectedVersion: z.number().int().positive().optional(),
    input: z.record(z.string(), jsonValueSchema).default({}),
  })
  .strict();

export const rerunSchema = startRunSchema.pick({ expectedVersion: true });

export const completeHumanTaskSchema = z
  .object({
    output: z.record(z.string(), jsonValueSchema).default({}),
  })
  .strict();

export const testRunSchema = z
  .object({
    input: z.record(z.string(), jsonValueSchema).default({}),
    /** 指定后仅测试该节点及其上游依赖；不传则测试整个草稿 */
    nodeId: z.string().min(1).optional(),
    canvas: editorCanvasDocumentSchema.optional(),
    business: businessConfigSchema.optional(),
  })
  .strict();

export interface RunTaskView {
  taskId: string | null;
  referenceTaskName: string | null;
  taskType: string | null;
  taskDefName: string | null;
  status: string | null;
  inputData: Record<string, unknown>;
  outputData: Record<string, unknown> | null;
  reasonForIncompletion: string | null;
  iteration: number | null;
  startTime: number | null;
  endTime: number | null;
  scheduledTime: number | null;
  pollCount: number | null;
  retryCount: number | null;
  workerId: string | null;
  workflowInstanceId: string | null;
}

export interface RunView {
  runId: string;
  workflowId: string;
  workflowName: string | null;
  workflowVersion: number;
  versionLabel?: string | null;
  definitionSnapshot?: { canvas: EditorCanvasDocument; business: WorkbenchBusinessConfig } | null;
  kind: 'production' | 'test';
  testNodeId: string | null;
  source: WorkflowRunSource;
  triggerId: string | null;
  conductorWorkflowId: string;
  status: string;
  input: Record<string, JsonValue>;
  businessIdentifier: string | null;
  output: Record<string, JsonValue> | null;
  reasonForIncompletion: string | null;
  startTime: number | null;
  endTime: number | null;
  createdAt: Date;
  tasks: RunTaskView[];
}

export interface StartRunMeta {
  source?: WorkflowRunSource;
  triggerId?: string | null;
  triggerUpdatedAt?: Date;
  slotMinute?: number;
  mappingError?: string;
}

export interface RunListQuery {
  keyword?: string;
  workflowId?: string;
  status?: string;
  kind?: WorkflowRunKind;
  source?: WorkflowRunSource;
  from?: Date;
  to?: Date;
  limit?: number;
  offset?: number;
}

export interface RunListResult {
  items: RunView[];
  total: number;
  limit: number;
  offset: number;
}

export interface HumanTaskView {
  runId: string;
  workflowId: string;
  workflowName: string | null;
  runStatus: string;
  runKind: WorkflowRunKind;
  workflowVersion: number;
  taskId: string;
  referenceTaskName: string | null;
  nodeId: string | null;
  title: string;
  description: string;
  assigneeRoles: string[];
  outputSchema: SchemaField[];
  status: string;
  inputData: Record<string, unknown>;
  outputData: Record<string, unknown> | null;
  iteration: number | null;
  startTime: number | null;
  endTime: number | null;
  createdAt: Date;
}

export interface RunEventView {
  type:
    | 'workflow_started'
    | 'workflow_completed'
    | 'workflow_failed'
    | 'task_started'
    | 'task_completed'
    | 'task_failed';
  timestamp: number;
  taskId: string | null;
  taskName: string | null;
  taskType: string | null;
  message: string;
}

/** 草稿测试使用独立的 Conductor 定义名，绝不覆盖正式发布版本 */
export function toTestWorkflowName(workflowId: string): string {
  return `ww_test_${workflowId}`;
}

/**
 * 截取目标节点及其全部上游依赖，生成可编译的测试草稿。
 * 若目标不是 End，自动追加一个无输出的测试 End 节点作为终点。
 */
export function buildNodeTestDraft(
  canvas: EditorCanvasDocument,
  business: WorkbenchBusinessConfig,
  targetNodeId: string,
): { canvas: EditorCanvasDocument; business: WorkbenchBusinessConfig } {
  const target = canvas.nodes.find((node) => node.id === targetNodeId);
  if (!target) {
    throw new BadRequestException({
      code: 'TEST_NODE_NOT_FOUND',
      message: `测试节点不存在: ${targetNodeId}`,
    });
  }
  if (target.kind === 'start') {
    throw new BadRequestException({
      code: 'START_NODE_NOT_TESTABLE',
      message: 'Start 节点无需单独测试，请测试后续节点或整个草稿',
    });
  }
  if (
    target.kind === 'parallel' ||
    target.kind === 'join' ||
    target.kind === 'loop'
  ) {
    throw new BadRequestException({
      code: 'CONTROL_NODE_NEEDS_FULL_TEST',
      message: `${target.kind} 节点依赖分支/循环体结构，请使用“测试整个草稿”`,
    });
  }

  const included = new Set<string>([targetNodeId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const edge of canvas.edges) {
      if (included.has(edge.target) && !included.has(edge.source)) {
        included.add(edge.source);
        changed = true;
      }
    }
  }

  const start = canvas.nodes.find((node) => node.kind === 'start');
  if (!start || !included.has(start.id)) {
    throw new BadRequestException({
      code: 'TEST_NODE_NOT_CONNECTED',
      message: `节点 ${target.label}（${target.id}）未连接到 Start 节点，无法单独测试`,
    });
  }

  const nodes = canvas.nodes.filter((node) => included.has(node.id));
  const edges = canvas.edges.filter(
    (edge) => included.has(edge.source) && included.has(edge.target),
  );
  const businessNodes: WorkbenchBusinessConfig['nodes'] = {};
  for (const [nodeId, config] of Object.entries(business.nodes)) {
    if (included.has(nodeId)) businessNodes[nodeId] = config;
  }

  if (target.kind !== 'end') {
    let endId = 'test_end';
    let endSuffix = 2;
    while (included.has(endId) || business.nodes[endId]) {
      endId = `test_end_${endSuffix}`;
      endSuffix += 1;
    }
    nodes.push({
      id: endId,
      kind: 'end',
      label: '测试结束',
      position: { x: target.position.x + 260, y: target.position.y },
    });
    businessNodes[endId] = { kind: 'end', outputs: [] };
    const edgeIds = new Set(edges.map((edge) => edge.id));
    const addEdge = (sourceHandle?: string) => {
      let edgeId = `e_${target.id}_${sourceHandle ?? endId}`;
      let suffix = 2;
      while (edgeIds.has(edgeId)) {
        edgeId = `e_${target.id}_${sourceHandle ?? endId}_${suffix}`;
        suffix += 1;
      }
      edgeIds.add(edgeId);
      edges.push({
        id: edgeId,
        source: target.id,
        target: endId,
        ...(sourceHandle ? { sourceHandle } : {}),
      });
    };

    if (target.kind === 'condition') {
      const targetConfig = businessNodes[target.id];
      if (targetConfig?.kind !== 'condition') {
        throw new BadRequestException({
          code: 'INVALID_TEST_DRAFT',
          message: `条件节点 ${target.id} 缺少业务配置`,
        });
      }
      for (const branch of targetConfig.branches) {
        addEdge(branch.id);
      }
    } else {
      addEdge();
    }
  }

  return {
    canvas: { ...canvas, nodes, edges },
    business: { nodes: businessNodes },
  };
}

export function mapTask(task: Record<string, unknown>): RunTaskView {
  return {
    taskId: typeof task.taskId === 'string' ? task.taskId : null,
    referenceTaskName:
      typeof task.referenceTaskName === 'string' ? task.referenceTaskName : null,
    taskType: typeof task.taskType === 'string' ? task.taskType : null,
    taskDefName:
      typeof task.taskDefName === 'string'
        ? task.taskDefName
        : typeof task.type === 'string'
          ? task.type
          : null,
    status: typeof task.status === 'string' ? task.status : null,
    inputData: isRecord(task.inputData) ? task.inputData : {},
    outputData: isRecord(task.outputData) ? task.outputData : null,
    reasonForIncompletion:
      typeof task.reasonForIncompletion === 'string'
        ? task.reasonForIncompletion
        : null,
    iteration: typeof task.iteration === 'number' ? task.iteration : null,
    startTime: typeof task.startTime === 'number' ? task.startTime : null,
    endTime: typeof task.endTime === 'number' ? task.endTime : null,
    scheduledTime:
      typeof task.scheduledTime === 'number' ? task.scheduledTime : null,
    pollCount: typeof task.pollCount === 'number' ? task.pollCount : null,
    retryCount: typeof task.retryCount === 'number' ? task.retryCount : null,
    workerId: typeof task.workerId === 'string' ? task.workerId : null,
    workflowInstanceId:
      typeof task.workflowInstanceId === 'string'
        ? task.workflowInstanceId
        : null,
  };
}

export function isHumanTaskAuthorized(
  currentUser: WorkbenchUserIdentity,
  workflowOwnerUserId: string | null,
  assigneeUsers: string[],
  assigneeRoles: string[],
): boolean {
  if (assigneeUsers.length > 0 || assigneeRoles.length > 0) {
    const userMatched =
      assigneeUsers.includes(currentUser.userId) ||
      assigneeUsers.includes(currentUser.username);
    const roleMatched = currentUser.roles.some((role) =>
      assigneeRoles.includes(role),
    );
    return userMatched || roleMatched;
  }
  return (
    workflowOwnerUserId === null || workflowOwnerUserId === currentUser.userId
  );
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  let nextIndex = 0;
  const runWorker = async (): Promise<void> => {
    while (true) {
      const current = nextIndex;
      nextIndex += 1;
      if (current >= items.length) return;
      results[current] = await mapper(items[current], current);
    }
  };
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}
