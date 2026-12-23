import { editorCanvasDocumentSchema, type EditorCanvasDocument } from './canvas.js';
import { businessConfigSchema, type WorkbenchBusinessConfig } from './business.js';
import {
  CONDUCTOR_SCHEMA_VERSION,
  WORKBENCH_AGENT_TASK_NAME,
  conductorTaskDefSchema,
  conductorWorkflowDefSchema,
  toConductorWorkflowName,
  type ConductorTaskDef,
  type ConductorWorkflowDef,
} from './conductor.js';
import { findInvalidReferences } from './refs.js';
import { validateSchemaDefinition, type EntityId, type JsonValue, type SchemaField } from './schema.js';
import { computeVariableVisibility } from './visibility.js';

// ---------------------------------------------------------------------------
// 编译层：把「编辑器画布 + Workbench 业务配置」编译为 Conductor 原生 WorkflowDef。
// 最小闭环仅支持 Start → Agent* → End 线性路径；其他控制节点显式报错，不伪造实现。
// ---------------------------------------------------------------------------

export class CompileValidationError extends Error {
  readonly code = 'COMPILE_VALIDATION_ERROR';
  constructor(
    message: string,
    readonly issues: string[] = [],
  ) {
    super(message);
    this.name = 'CompileValidationError';
  }
}

export class UnsupportedCompileFeatureError extends Error {
  readonly code = 'UNSUPPORTED_COMPILE_FEATURE';
  constructor(
    message: string,
    readonly nodeId?: EntityId,
    readonly nodeKind?: string,
  ) {
    super(message);
    this.name = 'UnsupportedCompileFeatureError';
  }
}

export interface CompileWorkflowInput {
  workflowId: string;
  version: number;
  canvas: EditorCanvasDocument;
  business: WorkbenchBusinessConfig;
}

export interface CompiledWorkflow {
  workflowDef: ConductorWorkflowDef;
  taskDef: ConductorTaskDef;
}

const SUPPORTED_LINEAR_KINDS = new Set(['start', 'agent', 'end']);

export function compileWorkflowDraft(input: CompileWorkflowInput): CompiledWorkflow {
  const canvasResult = editorCanvasDocumentSchema.safeParse(input.canvas);
  if (!canvasResult.success) {
    throw new CompileValidationError(
      '画布数据不合法',
      canvasResult.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
    );
  }
  const businessResult = businessConfigSchema.safeParse(input.business);
  if (!businessResult.success) {
    throw new CompileValidationError(
      '业务配置不合法',
      businessResult.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
    );
  }

  const canvas = canvasResult.data;
  const business = businessResult.data;
  validateDraftAlignment(canvas, business);

  const nodeById = new Map(canvas.nodes.map((node) => [node.id, node]));
  const startNodes = canvas.nodes.filter((node) => node.kind === 'start');
  const endNodes = canvas.nodes.filter((node) => node.kind === 'end');
  if (startNodes.length !== 1) {
    throw new CompileValidationError('工作流必须且只能包含一个 Start 节点');
  }
  if (endNodes.length !== 1) {
    throw new CompileValidationError('工作流必须且只能包含一个 End 节点');
  }

  const outgoing = new Map<EntityId, string[]>();
  for (const node of canvas.nodes) outgoing.set(node.id, []);
  for (const edge of canvas.edges) {
    if (!nodeById.has(edge.source) || !nodeById.has(edge.target)) {
      throw new CompileValidationError(`连线 ${edge.id} 引用了不存在的节点`);
    }
    if (edge.source === edge.target) {
      throw new CompileValidationError(`连线 ${edge.id} 不能连接节点自身`);
    }
    outgoing.get(edge.source)!.push(edge.target);
  }

  // 按线性主路径遍历，任何分叉/回路/未接入节点都显式拒绝
  const ordered: EditorCanvasDocument['nodes'] = [];
  const visited = new Set<EntityId>();
  let current = startNodes[0];
  while (true) {
    if (visited.has(current.id)) {
      throw new UnsupportedCompileFeatureError(
        `节点 ${current.id} 存在回路，最小闭环请使用显式 Loop 节点`,
        current.id,
      );
    }
    visited.add(current.id);
    if (!SUPPORTED_LINEAR_KINDS.has(current.kind)) {
      throw new UnsupportedCompileFeatureError(
        `节点 ${current.id}（${current.kind}）的 Conductor 编译尚未在最小闭环中实现`,
        current.id,
        current.kind,
      );
    }
    ordered.push(current);

    const targets = outgoing.get(current.id) ?? [];
    if (current.kind === 'end') {
      if (targets.length > 0) {
        throw new CompileValidationError('End 节点不能有出边');
      }
      break;
    }
    if (targets.length !== 1) {
      throw new UnsupportedCompileFeatureError(
        `节点 ${current.id} 存在 ${targets.length} 条出边，当前仅支持线性路径`,
        current.id,
        current.kind,
      );
    }
    current = nodeById.get(targets[0])!;
  }

  const unvisited = canvas.nodes.filter((node) => !visited.has(node.id));
  if (unvisited.length > 0) {
    throw new UnsupportedCompileFeatureError(
      `存在未接入主执行路径的节点: ${unvisited.map((node) => `${node.id}(${node.kind})`).join(', ')}`,
    );
  }

  const visibility = computeVariableVisibility(canvas, business);
  const startNode = startNodes[0];
  const endNode = endNodes[0];

  const startConfig = business.nodes[startNode.id];
  if (!startConfig || startConfig.kind !== 'start') {
    throw new CompileValidationError('Start 节点缺少业务配置');
  }
  const startSchemaIssues = validateSchemaDefinition(startConfig.inputSchema);
  if (startSchemaIssues.length > 0) {
    throw new CompileValidationError(
      'Start 输入定义不合法',
      startSchemaIssues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
    );
  }
  const tasks = ordered
    .filter((node) => node.kind === 'agent')
    .map((node) => {
      const config = business.nodes[node.id];
      if (!config || config.kind !== 'agent') {
        throw new CompileValidationError(`Agent 节点 ${node.id} 缺少业务配置`);
      }
      if (!config.agentCode.trim()) {
        throw new CompileValidationError(`Agent 节点 ${node.id} 缺少 Agent 引用 (agentCode)`);
      }
      if (!config.instruction.trim()) {
        throw new CompileValidationError(`Agent 节点 ${node.id} 缺少任务指令`);
      }
      const schemaIssues = validateSchemaDefinition(config.outputSchema ?? []);
      if (schemaIssues.length > 0) {
        throw new CompileValidationError(
          `Agent 节点 ${node.id} 输出约定不合法`,
          schemaIssues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
        );
      }
      const allowedTokens = (visibility[node.id] ?? []).map((variable) => variable.token);
      const invalid = findInvalidReferences(
        { instruction: config.instruction, inputs: config.inputs ?? {} },
        allowedTokens,
      );
      if (invalid.length > 0) {
        throw new CompileValidationError(
          `Agent 节点 ${node.id} 引用了不可见变量: ${invalid.join(', ')}`,
          invalid,
        );
      }

      return {
        name: WORKBENCH_AGENT_TASK_NAME,
        taskReferenceName: node.id,
        type: 'SIMPLE' as const,
        description: node.label,
        inputParameters: {
          agentCode: config.agentCode,
          instruction: config.instruction,
          inputs: toJsonValue(config.inputs ?? {}),
          outputSchema: toJsonValue(config.outputSchema ?? []),
        },
        ...(config.execution?.retryCount !== undefined
          ? { retryCount: config.execution.retryCount }
          : {}),
        ...(config.execution?.timeoutSeconds !== undefined
          ? { timeoutSeconds: config.execution.timeoutSeconds }
          : {}),
      };
    });

  const endConfig = business.nodes[endNode.id];
  if (!endConfig || endConfig.kind !== 'end') {
    throw new CompileValidationError('End 节点缺少业务配置');
  }
  const outputParameters: Record<string, JsonValue> = {};
  const names = new Set<string>();
  const endAllowedTokens = (visibility[endNode.id] ?? []).map((variable) => variable.token);
  for (const mapping of endConfig.outputs) {
    if (names.has(mapping.name)) {
      throw new CompileValidationError(`End 输出字段名重复: ${mapping.name}`);
    }
    names.add(mapping.name);
    const invalid = findInvalidReferences(mapping.value, endAllowedTokens);
    if (invalid.length > 0) {
      throw new CompileValidationError(
        `End 输出 ${mapping.name} 引用了不可见变量: ${invalid.join(', ')}`,
        invalid,
      );
    }
    outputParameters[mapping.name] = toJsonValue(mapping.value);
  }

  const workflowDef = conductorWorkflowDefSchema.parse({
    name: toConductorWorkflowName(input.workflowId),
    version: input.version,
    schemaVersion: CONDUCTOR_SCHEMA_VERSION,
    description: `Workbench Workflow ${input.workflowId} v${input.version}`,
    tasks,
    inputParameters: startConfig.inputSchema.map((field) => field.name),
    outputParameters,
  });

  const taskDef = conductorTaskDefSchema.parse({
    name: WORKBENCH_AGENT_TASK_NAME,
    description: 'Workbench Agent 执行任务：Worker 通过 WORKBENCH_PORT 调用真实 Agent',
    retryCount: 0,
    timeoutSeconds: 360,
    responseTimeoutSeconds: 300,
    pollTimeoutSeconds: 60,
    timeoutPolicy: 'TIME_OUT_WF',
    retryLogic: 'FIXED',
    retryDelaySeconds: 1,
  });

  return { workflowDef, taskDef };
}

function validateDraftAlignment(
  canvas: EditorCanvasDocument,
  business: WorkbenchBusinessConfig,
): void {
  const ids = new Set<EntityId>();
  for (const node of canvas.nodes) {
    if (ids.has(node.id)) {
      throw new CompileValidationError(`节点 id 重复: ${node.id}`);
    }
    ids.add(node.id);
  }
  for (const node of canvas.nodes) {
    const config = business.nodes[node.id];
    if (!config) {
      throw new CompileValidationError(`节点 ${node.id} 缺少业务配置`);
    }
    if (config.kind !== node.kind) {
      throw new CompileValidationError(
        `节点 ${node.id} 类型不一致：画布为 ${node.kind}，业务配置为 ${config.kind}`,
      );
    }
  }
  for (const nodeId of Object.keys(business.nodes)) {
    if (!ids.has(nodeId)) {
      throw new CompileValidationError(`业务配置引用了不存在的节点: ${nodeId}`);
    }
  }
}

/** 保证进入 Conductor 定义的值严格可 JSON 序列化，剔除 undefined */
function toJsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

export type { SchemaField };
