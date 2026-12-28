import { editorCanvasDocumentSchema, type EditorCanvasDocument } from './canvas.js';
import {
  businessConfigSchema,
  type BusinessNodeConfig,
  type WorkbenchBusinessConfig,
  type WorkflowDraft,
} from './business.js';
import {
  CONDUCTOR_SCHEMA_VERSION,
  WORKBENCH_AGENT_TASK_NAME,
  WORKBENCH_SUPERVISOR_TASK_NAME,
  conductorTaskDefSchema,
  conductorWorkflowDefSchema,
  toConductorWorkflowName,
  type ConductorTaskDef,
  type ConductorWorkflowDef,
} from './conductor.js';
import {
  compileStructuredRef,
  findInvalidReferences,
  type ConditionOperand,
  type ConditionRule,
  type ValueExpr,
} from './refs.js';
import { validateSchemaDefinition, type EntityId, type JsonValue, type SchemaField, type SchemaFieldType } from './schema.js';
import {
  computeVariableVisibility,
  getConditionBranchVariables,
  getJoinBranchVariables,
  getLoopBodyVariables,
} from './visibility.js';

// ---------------------------------------------------------------------------
// 编译层：把「编辑器画布 + Workbench 业务配置」编译为 Conductor 原生 WorkflowDef。
// 控制节点语义：
// - Condition：分支连线 sourceHandle = branch id，分支在首个共同后支配节点汇聚 → SWITCH javascript
// - Parallel/Join：Parallel 多个分支最终汇聚到同一 Join 节点 → FORK_JOIN + JOIN
// - Loop：循环体节点 parentId = loop.id，loop -> 循环体首节点 -> ... -> loop 回边，loop 另有一条退出边 → DO_WHILE
// - Human：HUMAN 任务，由业务侧接口推进完成
// - Supervisor：SIMPLE 任务 + Worker 受控调度（allowedAgents / maxSteps）
// ---------------------------------------------------------------------------

export class CompileValidationError extends Error {
  readonly code = 'COMPILE_VALIDATION_ERROR';
  constructor(
    message: string,
    readonly issues: string[] = [],
    readonly nodeId?: EntityId,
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
  /** 兼容旧字段：Agent 任务定义 */
  taskDef: ConductorTaskDef;
  /** 需要注册到 Conductor 的全部任务定义（Agent + Supervisor） */
  taskDefs: ConductorTaskDef[];
}

type WorkflowTask = Record<string, unknown>;
type CanvasNode = EditorCanvasDocument['nodes'][number];
type CanvasEdge = EditorCanvasDocument['edges'][number];

/**
 * 返回 Agent 的直接上游自动交接来源。编译器和编辑器预览共用此规则，
 * 只交接 Agent、Human、Supervisor、Join 的真实节点输出。
 */
export function getAgentHandoffSources(
  draft: WorkflowDraft,
  nodeId: string,
  nodeIndex?: ReadonlyMap<EntityId, CanvasNode>,
): CanvasNode[] {
  const target = draft.canvas.nodes.find((node) => node.id === nodeId);
  const targetConfig = draft.business.nodes[nodeId];
  if (
    !target ||
    target.kind !== 'agent' ||
    targetConfig?.kind !== 'agent' ||
    targetConfig.inheritUpstream === false
  ) return [];

  const handoffKinds = new Set(['agent', 'human', 'supervisor', 'join']);
  return draft.canvas.edges
    .filter((edge) => edge.target === nodeId)
    .map((edge) => nodeIndex?.get(edge.source) ?? draft.canvas.nodes.find((node) => node.id === edge.source))
    .filter((source): source is CanvasNode => Boolean(source && handoffKinds.has(source.kind)));
}

function sanitizeLoopVarSegment(segment: string): string {
  return segment.replace(/[^a-zA-Z0-9_]/g, '_');
}

/** Conductor workflow.variables 中保存循环跨轮变量的键名 */
export function toLoopVariableKey(loopNodeId: string, varName: string): string {
  return `loop_${sanitizeLoopVarSegment(loopNodeId)}_${sanitizeLoopVarSegment(varName)}`;
}

/** Conductor workflow.variables 中保存循环输出映射的键名 */
export function toLoopOutputVariableKey(loopNodeId: string, outputName: string): string {
  return `loop_out_${sanitizeLoopVarSegment(loopNodeId)}_${sanitizeLoopVarSegment(outputName)}`;
}

/** Conductor workflow.variables 中保存循环退出条件命中标记的键名 */
export function toLoopExitMetVariableKey(loopNodeId: string): string {
  return `loop_exit_met_${sanitizeLoopVarSegment(loopNodeId)}`;
}

/** Conductor workflow.variables 中保存并行汇聚（Join）输出映射的键名 */
export function toJoinOutputVariableKey(joinNodeId: string, outputName: string): string {
  return `join_out_${sanitizeLoopVarSegment(joinNodeId)}_${sanitizeLoopVarSegment(outputName)}`;
}

/** Conductor workflow.variables 中保存条件分支（Condition）归一化输出的键名 */
export function toConditionOutputVariableKey(conditionNodeId: string, outputName: string): string {
  return `cond_out_${sanitizeLoopVarSegment(conditionNodeId)}_${sanitizeLoopVarSegment(outputName)}`;
}

interface LoopTokenRewrites {
  /** `${loopId}.vars.${varName}` -> `workflow.variables.${key}` */
  varMap: Map<string, string>;
  /** `${nodeId}.output.${outName}` -> `workflow.variables.${key}` (Loop / Join / Condition) */
  outputMap: Map<string, string>;
}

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
  validatePhysicalVariableKeys(canvas, business);

  const visibility = computeVariableVisibility(canvas, business);
  const compiler = new DraftCompiler(canvas, business, visibility);
  const tasks = compiler.compile();

  const startNodes = canvas.nodes.filter((node) => node.kind === 'start');
  const endNodes = canvas.nodes.filter((node) => node.kind === 'end');
  const startNode = startNodes[0];
  const endNode = endNodes[0];
  const startConfig = business.nodes[startNode.id];
  if (!startConfig || startConfig.kind !== 'start') {
    throw new CompileValidationError('Start 节点缺少业务配置', [], startNode.id);
  }
  const startSchemaIssues = validateSchemaDefinition(startConfig.inputSchema);
  if (startSchemaIssues.length > 0) {
    throw new CompileValidationError(
      'Start 输入定义不合法',
      startSchemaIssues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
      startNode.id,
    );
  }

  const endConfig = business.nodes[endNode.id];
  if (!endConfig || endConfig.kind !== 'end') {
    throw new CompileValidationError('End 节点缺少业务配置', [], endNode.id);
  }
  const outputParameters: Record<string, JsonValue> = {};
  const names = new Set<string>();
  const endAllowedTokens = (visibility[endNode.id] ?? []).map((variable) => variable.token);
  for (const mapping of endConfig.outputs) {
    if (names.has(mapping.name)) {
      throw new CompileValidationError(`End 输出字段名重复: ${mapping.name}`, [], endNode.id);
    }
    names.add(mapping.name);
    const invalid = findInvalidReferences(mapping.value, endAllowedTokens);
    if (invalid.length > 0) {
      throw new CompileValidationError(
        `End 输出 ${mapping.name} 引用了不可见变量: ${invalid.join(', ')}`,
        invalid,
        endNode.id,
      );
    }
    outputParameters[mapping.name] = toJsonValue(mapping.value);
  }

  if (tasks.length === 0) {
    throw new CompileValidationError('工作流至少需要一个可执行任务（Start 与 End 之间不能为空）', [], startNode.id);
  }

  const rewrites = compiler.getTokenRewrites();
  const rewrittenTasks = rewriteLoopTokensInValue(tasks, rewrites) as WorkflowTask[];
  const rewrittenOutputs = rewriteLoopTokensInValue(outputParameters, rewrites) as Record<string, JsonValue>;

  const workflowDef = conductorWorkflowDefSchema.parse({
    name: toConductorWorkflowName(input.workflowId),
    version: input.version,
    schemaVersion: CONDUCTOR_SCHEMA_VERSION,
    description: `Workbench Workflow ${input.workflowId} v${input.version}`,
    tasks: rewrittenTasks,
    inputParameters: startConfig.inputSchema.map((field) => field.name),
    outputParameters: rewrittenOutputs,
  });

  const agentTaskDef = conductorTaskDefSchema.parse({
    name: WORKBENCH_AGENT_TASK_NAME,
    description: 'Workbench Agent 执行任务：Worker 通过 WORKBENCH_PORT 调用真实 Agent',
    retryCount: 2,
    timeoutSeconds: 360,
    responseTimeoutSeconds: 300,
    pollTimeoutSeconds: 60,
    timeoutPolicy: 'TIME_OUT_WF',
    retryLogic: 'EXPONENTIAL_BACKOFF',
    retryDelaySeconds: 2,
  });
  const supervisorTaskDef = conductorTaskDefSchema.parse({
    name: WORKBENCH_SUPERVISOR_TASK_NAME,
    description: 'Workbench Supervisor 受控调度任务：Worker 按 allowedAgents/maxSteps 依次调用真实 Agent',
    retryCount: 0,
    timeoutSeconds: 900,
    responseTimeoutSeconds: 600,
    pollTimeoutSeconds: 60,
    timeoutPolicy: 'TIME_OUT_WF',
    retryLogic: 'FIXED',
    retryDelaySeconds: 1,
  });

  return {
    workflowDef,
    taskDef: agentTaskDef,
    taskDefs: [agentTaskDef, supervisorTaskDef],
  };
}

/** 编译后所有控制节点共享 workflow.variables，必须在全图范围确保物理键唯一。 */
function validatePhysicalVariableKeys(
  canvas: EditorCanvasDocument,
  business: WorkbenchBusinessConfig,
): void {
  const physicalKeys = new Map<string, string>();
  const register = (key: string, logical: string, nodeId: string) => {
    const previous = physicalKeys.get(key);
    if (previous && previous !== logical) {
      throw new CompileValidationError(
        `控制节点变量物理键冲突: ${key}（${previous} 与 ${logical}）`,
        [],
        nodeId,
      );
    }
    physicalKeys.set(key, logical);
  };

  for (const node of canvas.nodes) {
    const config = business.nodes[node.id];
    if (!config) continue;
    if (config.kind === 'loop') {
      for (const variable of config.variables ?? []) {
        register(
          toLoopVariableKey(node.id, variable.name),
          `loop variable ${node.id}.${variable.name}`,
          node.id,
        );
      }
      for (const mapping of config.outputMappings ?? []) {
        register(
          toLoopOutputVariableKey(node.id, mapping.name),
          `loop output ${node.id}.${mapping.name}`,
          node.id,
        );
      }
      if (config.mode === 'condition' && config.exitCondition) {
        register(toLoopExitMetVariableKey(node.id), `loop exit ${node.id}`, node.id);
      }
    } else if (config.kind === 'condition') {
      for (const branch of config.branches) {
        for (const mapping of branch.outputMappings ?? []) {
          register(
            toConditionOutputVariableKey(node.id, mapping.name),
            `condition output ${node.id}.${mapping.name}`,
            node.id,
          );
        }
      }
    } else if (config.kind === 'join') {
      for (const mapping of config.outputMappings ?? []) {
        register(
          toJoinOutputVariableKey(node.id, mapping.name),
          `join output ${node.id}.${mapping.name}`,
          node.id,
        );
      }
    }
  }
}

interface SequenceResult {
  tasks: WorkflowTask[];
  /** 停在某个 stop 节点时返回该节点 id；到达 End 返回 null */
  nextNodeId: EntityId | null;
}

class DraftCompiler {
  private readonly nodes = new Map<EntityId, CanvasNode>();
  private readonly outgoing = new Map<EntityId, CanvasEdge[]>();
  private readonly incoming = new Map<EntityId, CanvasEdge[]>();
  private readonly order = new Map<EntityId, number>();
  private readonly visited = new Set<EntityId>();
  private readonly draft: WorkflowDraft;
  private readonly startId: EntityId;
  private readonly endId: EntityId;
  private postDominatorsCache: Map<EntityId, Set<EntityId>> | null = null;
  private readonly tokenRewrites: LoopTokenRewrites = {
    varMap: new Map<string, string>(),
    outputMap: new Map<string, string>(),
  };

  getTokenRewrites(): LoopTokenRewrites {
    return this.tokenRewrites;
  }

  constructor(
    private readonly canvas: EditorCanvasDocument,
    private readonly business: WorkbenchBusinessConfig,
    private readonly visibility: ReturnType<typeof computeVariableVisibility>,
  ) {
    this.draft = { canvas, business };
    canvas.nodes.forEach((node, index) => {
      this.nodes.set(node.id, node);
      this.outgoing.set(node.id, []);
      this.incoming.set(node.id, []);
      this.order.set(node.id, index);
    });
    for (const edge of canvas.edges) {
      if (!this.nodes.has(edge.source) || !this.nodes.has(edge.target)) {
        throw new CompileValidationError(`连线 ${edge.id} 引用了不存在的节点`);
      }
      if (edge.source === edge.target) {
        throw new CompileValidationError(`连线 ${edge.id} 不能连接节点自身`, [], edge.source);
      }
      this.outgoing.get(edge.source)!.push(edge);
      this.incoming.get(edge.target)!.push(edge);
    }
    const starts = canvas.nodes.filter((node) => node.kind === 'start');
    const ends = canvas.nodes.filter((node) => node.kind === 'end');
    if (starts.length !== 1) {
      throw new CompileValidationError('工作流必须且只能包含一个 Start 节点');
    }
    if (ends.length !== 1) {
      throw new CompileValidationError('工作流必须且只能包含一个 End 节点');
    }
    this.startId = starts[0].id;
    this.endId = ends[0].id;
  }

  compile(): WorkflowTask[] {
    const startNode = this.requireNode(this.startId);
    if (startNode.kind !== 'start') throw new CompileValidationError('Start 节点类型异常');

    // 循环体约束：所有 parentId 指向的节点必须被对应循环覆盖
    for (const node of this.canvas.nodes) {
      if (node.parentId && !this.nodes.has(node.parentId)) {
        throw new CompileValidationError(`节点 ${node.id} 的 parentId 指向不存在的节点 ${node.parentId}`, [], node.id);
      }
    }

    const startEdges = this.outgoing.get(this.startId) ?? [];
    if (startEdges.length !== 1) {
      throw new CompileValidationError(
        `Start 节点必须且只能有一条出边（当前 ${startEdges.length} 条）`,
        [],
        this.startId,
      );
    }
    this.visited.add(this.startId);
    const result = this.compileSequence(startEdges[0].target, new Set<EntityId>());
    if (result.nextNodeId !== null) {
      throw new CompileValidationError(`执行路径意外停在节点 ${result.nextNodeId}`, [], result.nextNodeId);
    }
    if (!this.visited.has(this.endId)) {
      throw new CompileValidationError('执行路径未到达 End 节点', [], this.endId);
    }
    const unvisited = this.canvas.nodes.filter((node) => !this.visited.has(node.id));
    if (unvisited.length > 0) {
      throw new CompileValidationError(
        `存在未接入主执行路径的节点: ${unvisited.map((node) => `${node.id}(${node.kind})`).join(', ')}`,
        [],
        unvisited[0].id,
      );
    }
    return result.tasks;
  }

  private compileSequence(startId: EntityId | null, stop: Set<EntityId>): SequenceResult {
    const tasks: WorkflowTask[] = [];
    let currentId = startId;
    while (currentId !== null) {
      if (stop.has(currentId)) {
        return { tasks, nextNodeId: currentId };
      }
      if (this.visited.has(currentId)) {
        throw new CompileValidationError(
          `节点 ${currentId} 被重复执行或存在未使用 Loop 的回路`,
          [],
          currentId,
        );
      }
      const node = this.requireNode(currentId);
      const config = this.business.nodes[node.id];

      if (node.kind === 'start') {
        throw new CompileValidationError('Start 节点不能出现在流程后续路径中', [], node.id);
      }
      if (node.kind === 'end') {
        this.visited.add(node.id);
        return { tasks, nextNodeId: null };
      }
      if (node.kind === 'join') {
        throw new CompileValidationError(
          `Join 节点 ${node.id} 缺少对应的 Parallel 分支，Join 只能作为并行分支的汇聚点`,
          [],
          node.id,
        );
      }
      if (!config || config.kind !== node.kind) {
        throw new CompileValidationError(`节点 ${node.id} 缺少匹配的业务配置`, [], node.id);
      }

      if (node.kind === 'agent' && config.kind === 'agent') {
        this.visited.add(node.id);
        tasks.push(this.compileAgent(node, config));
        currentId = this.singleSuccessor(node.id, 'Agent');
        continue;
      }
      if (node.kind === 'human' && config.kind === 'human') {
        this.visited.add(node.id);
        tasks.push(this.compileHuman(node, config));
        currentId = this.singleSuccessor(node.id, 'Human');
        continue;
      }
      if (node.kind === 'supervisor' && config.kind === 'supervisor') {
        this.visited.add(node.id);
        tasks.push(this.compileSupervisor(node, config));
        currentId = this.singleSuccessor(node.id, 'Supervisor');
        continue;
      }
      if (node.kind === 'condition' && config.kind === 'condition') {
        this.visited.add(node.id);
        const { task, mergeNodeId } = this.compileCondition(node, config, stop);
        tasks.push(task);
        currentId = mergeNodeId;
        continue;
      }
      if (node.kind === 'parallel') {
        this.visited.add(node.id);
        const compiled = this.compileParallel(node);
        tasks.push(...compiled.tasks);
        currentId = compiled.nextNodeId;
        continue;
      }
      if (node.kind === 'loop' && config.kind === 'loop') {
        this.visited.add(node.id);
        const compiled = this.compileLoop(node, config);
        tasks.push(...compiled.tasks);
        currentId = compiled.nextNodeId;
        continue;
      }
      throw new CompileValidationError(`不支持的节点类型: ${String(node.kind)}`, [], node.id);
    }
    return { tasks, nextNodeId: null };
  }

  private compileAgent(
    node: CanvasNode,
    config: Extract<BusinessNodeConfig, { kind: 'agent' }>,
  ): WorkflowTask {
    if (!config.agentCode.trim()) {
      throw new CompileValidationError(`Agent 节点 ${node.id} 缺少 Agent 引用 (agentCode)`, [], node.id);
    }
    if (!config.instruction.trim()) {
      throw new CompileValidationError(`Agent 节点 ${node.id} 缺少任务指令`, [], node.id);
    }
    const schemaIssues = validateSchemaDefinition(config.outputSchema ?? []);
    if (schemaIssues.length > 0) {
      throw new CompileValidationError(
        `Agent 节点 ${node.id} 输出约定不合法`,
        schemaIssues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
        node.id,
      );
    }
    const invalid = findInvalidReferences(
      { instruction: config.instruction, inputs: config.inputs ?? {} },
      this.allowedTokens(node.id),
    );
    if (invalid.length > 0) {
      throw new CompileValidationError(
        `Agent 节点 ${node.id} 引用了不可见变量: ${invalid.join(', ')}`,
        invalid,
        node.id,
      );
    }
    const inheritUpstream = config.inheritUpstream ?? true;
    const upstreamHandoff: Record<string, JsonValue> = {};
    if (inheritUpstream) {
      for (const src of getAgentHandoffSources(this.draft, node.id, this.nodes)) {
        const sourceConfig = this.business.nodes[src.id];
        const outputMappings = sourceConfig?.kind === 'join' ? sourceConfig.outputMappings ?? [] : [];
        upstreamHandoff[src.id] = {
          nodeId: src.id,
          label: src.label,
          kind: src.kind,
          ...(outputMappings.length > 0
            ? {
                // 复用显式 Join 输出引用，最终由同一映射改写为工作流变量。
                output: Object.fromEntries(
                  outputMappings.map((mapping) => [mapping.name, `\${${src.id}.output.${mapping.name}}`]),
                ),
              }
            : { output: `\${${src.id}.output}` }),
        };
      }
    }

    return {
      name: WORKBENCH_AGENT_TASK_NAME,
      taskReferenceName: node.id,
      type: 'SIMPLE',
      description: node.label,
      inputParameters: {
        agentCode: config.agentCode,
        instruction: config.instruction,
        inheritUpstream,
        upstreamHandoff,
        inputs: toJsonValue(config.inputs ?? {}),
        outputSchema: toJsonValue(config.outputSchema ?? []),
        session: config.session ?? 'isolated',
      },
      ...(config.execution?.retryCount !== undefined
        ? { retryCount: config.execution.retryCount }
        : {}),
      ...(config.execution?.timeoutSeconds !== undefined
        ? { timeoutSeconds: config.execution.timeoutSeconds }
        : {}),
    };
  }

  private compileHuman(
    node: CanvasNode,
    config: Extract<BusinessNodeConfig, { kind: 'human' }>,
  ): WorkflowTask {
    const schemaIssues = validateSchemaDefinition(config.outputSchema ?? []);
    if (schemaIssues.length > 0) {
      throw new CompileValidationError(
        `Human 节点 ${node.id} 输出约定不合法`,
        schemaIssues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
        node.id,
      );
    }
    if (!config.title.trim()) {
      throw new CompileValidationError(`Human 节点 ${node.id} 缺少任务标题`, [], node.id);
    }
    const validRoles = config.assigneeRoles.filter((role) => role.trim().length > 0);
    const validUsers = (config.assigneeUsers ?? []).filter((user) => user.trim().length > 0);
    if (
      (validRoles.length === 0 && validUsers.length === 0) ||
      validRoles.length !== config.assigneeRoles.length ||
      validUsers.length !== (config.assigneeUsers ?? []).length
    ) {
      throw new CompileValidationError(`Human 节点 ${node.id} 至少需要配置处理角色或指定处理人`, [], node.id);
    }
    const invalid = findInvalidReferences(
      { description: config.description ?? '' },
      this.allowedTokens(node.id),
    );
    if (invalid.length > 0) {
      throw new CompileValidationError(
        `Human 节点 ${node.id} 的任务说明引用了不可见变量: ${invalid.join(', ')}`,
        invalid,
        node.id,
      );
    }
    return {
      name: 'human_approval',
      taskReferenceName: node.id,
      type: 'HUMAN',
      description: node.label,
      inputParameters: toJsonValue({
        mode: config.mode ?? 'approval',
        title: config.title,
        description: config.description ?? '',
        assigneeRoles: validRoles,
        assigneeUsers: validUsers,
        outputSchema: config.outputSchema ?? [],
      }),
    };
  }

  private compileSupervisor(
    node: CanvasNode,
    config: Extract<BusinessNodeConfig, { kind: 'supervisor' }>,
  ): WorkflowTask {
    if (!config.goal.trim()) {
      throw new CompileValidationError(`Supervisor 节点 ${node.id} 缺少编排目标`, [], node.id);
    }
    if (config.allowedAgents.length === 0 || config.allowedAgents.some((agent) => !agent.trim())) {
      throw new CompileValidationError(`Supervisor 节点 ${node.id} 缺少允许调用的 Agent`, [], node.id);
    }
    const schemaIssues = validateSchemaDefinition(config.outputSchema ?? []);
    if (schemaIssues.length > 0) {
      throw new CompileValidationError(
        `Supervisor 节点 ${node.id} 输出约定不合法`,
        schemaIssues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
        node.id,
      );
    }
    const invalid = findInvalidReferences({ goal: config.goal }, this.allowedTokens(node.id));
    if (invalid.length > 0) {
      throw new CompileValidationError(
        `Supervisor 节点 ${node.id} 的编排目标引用了不可见变量: ${invalid.join(', ')}`,
        invalid,
        node.id,
      );
    }
    return {
      name: WORKBENCH_SUPERVISOR_TASK_NAME,
      taskReferenceName: node.id,
      type: 'SIMPLE',
      description: node.label,
      inputParameters: toJsonValue({
        goal: config.goal,
        allowedAgents: config.allowedAgents,
        maxSteps: config.maxSteps,
        outputSchema: config.outputSchema ?? [],
      }),
    };
  }

  private compileCondition(
    node: CanvasNode,
    config: Extract<BusinessNodeConfig, { kind: 'condition' }>,
    outerStop: Set<EntityId>,
  ): { task: WorkflowTask; mergeNodeId: EntityId } {
    const branchIds = new Set<string>();
    for (const branch of config.branches) {
      if (branchIds.has(branch.id)) {
        throw new CompileValidationError(`Condition 节点 ${node.id} 分支 id 重复: ${branch.id}`, [], node.id);
      }
      branchIds.add(branch.id);
    }
    if (config.defaultBranchId && !branchIds.has(config.defaultBranchId)) {
      throw new CompileValidationError(
        `Condition 节点 ${node.id} 的默认分支 ${config.defaultBranchId} 不存在`,
        [],
        node.id,
      );
    }

    // sourceHandle 必须对应分支 id
    const branchEdge = new Map<string, CanvasEdge>();
    for (const edge of this.outgoing.get(node.id) ?? []) {
      if (!edge.sourceHandle) {
        throw new CompileValidationError(
          `Condition 节点 ${node.id} 的连线 ${edge.id} 未从分支端口连出（缺少 sourceHandle）`,
          [],
          node.id,
        );
      }
      if (!branchIds.has(edge.sourceHandle)) {
        throw new CompileValidationError(
          `Condition 节点 ${node.id} 的连线 ${edge.id} 指向不存在的分支 ${edge.sourceHandle}`,
          [],
          node.id,
        );
      }
      if (branchEdge.has(edge.sourceHandle)) {
        throw new CompileValidationError(
          `Condition 节点 ${node.id} 的分支 ${edge.sourceHandle} 连接了多条边`,
          [],
          node.id,
        );
      }
      branchEdge.set(edge.sourceHandle, edge);
    }

    const mergeNodeId = this.computeMergeNode(node.id);
    const branchTasks = new Map<string, WorkflowTask[]>();
    for (const branch of config.branches) {
      const invalid = findInvalidReferences(branch.rule, this.allowedTokens(node.id));
      if (invalid.length > 0) {
        throw new CompileValidationError(
          `Condition 节点 ${node.id} 分支「${branch.label}」引用了不可见变量: ${invalid.join(', ')}`,
          invalid,
          node.id,
        );
      }
      const edge = branchEdge.get(branch.id);
      if (!edge) {
        throw new CompileValidationError(
          `Condition 分支「${branch.label}」(${branch.id}) 未连接目标节点`,
          [],
          node.id,
        );
      }
      const branchStop = new Set<EntityId>([...outerStop, mergeNodeId]);
      const compiledBranch = this.compileSequence(edge.target, branchStop);
      if (compiledBranch.nextNodeId !== mergeNodeId) {
        throw new CompileValidationError(
          `Condition 分支「${branch.label}」(${branch.id}) 未汇聚到节点 ${mergeNodeId}`,
          [],
          node.id,
        );
      }
      const branchTaskList = [...compiledBranch.tasks];
      const branchMappings = branch.outputMappings ?? [];
      if (branchMappings.length > 0) {
        const branchAllowedTokens = getConditionBranchVariables(
          this.canvas,
          this.business,
          node.id,
          branch.id,
        ).map((variable) => variable.token);
        const setVarInputs: Record<string, JsonValue> = {};
        const seenNames = new Set<string>();
        for (const mapping of branchMappings) {
          if (seenNames.has(mapping.name)) {
            throw new CompileValidationError(
              `Condition 分支「${branch.label}」存在重复归一化输出字段: ${mapping.name}`,
              [],
              node.id,
            );
          }
          seenNames.add(mapping.name);
          const invalidMappingRefs = findInvalidReferences(mapping.value, branchAllowedTokens);
          if (invalidMappingRefs.length > 0) {
            throw new CompileValidationError(
              `Condition 分支「${branch.label}」输出映射 ${mapping.name} 引用了不可见变量: ${invalidMappingRefs.join(', ')}`,
              invalidMappingRefs,
              node.id,
            );
          }
          const varKey = toConditionOutputVariableKey(node.id, mapping.name);
          setVarInputs[varKey] = toJsonValue(mapping.value);
          this.tokenRewrites.outputMap.set(
            `${node.id}.output.${mapping.name}`,
            `workflow.variables.${varKey}`,
          );
        }
        branchTaskList.push({
          name: `${node.id}__${branch.id}__outputs`,
          taskReferenceName: `${node.id}__${branch.id}__outputs`,
          type: 'SET_VARIABLE',
          description: `${node.label} · ${branch.label} 输出归一化`,
          inputParameters: setVarInputs,
        });
      }
      branchTasks.set(branch.id, branchTaskList);
    }

    const { inputParameters, ruleJs } = this.createRuleCompiler();

    const defaultBranch = config.defaultBranchId
      ? config.branches.find((branch) => branch.id === config.defaultBranchId)
      : undefined;
    const decisionCases: Record<string, WorkflowTask[]> = {};
    const statements: string[] = [];
    for (const branch of config.branches) {
      if (branch.id === config.defaultBranchId) continue;
      decisionCases[branch.id] = branchTasks.get(branch.id) ?? [];
      statements.push(`if (${ruleJs(branch.rule)}) { return ${JSON.stringify(branch.id)}; }`);
    }
    const fallback = defaultBranch ? JSON.stringify(defaultBranch.id) : "''";
    const expression = `(function () { ${statements.join(' ')} return ${fallback}; })()`;

    const task: WorkflowTask = {
      name: node.id,
      taskReferenceName: node.id,
      type: 'SWITCH',
      description: node.label,
      evaluatorType: 'javascript',
      expression,
      ...(Object.keys(inputParameters).length > 0 ? { inputParameters } : {}),
      decisionCases,
      ...(defaultBranch ? { defaultCase: branchTasks.get(defaultBranch.id) ?? [] } : {}),
    };
    return { task, mergeNodeId };
  }

  private compileParallel(node: CanvasNode): {
    tasks: WorkflowTask[];
    nextNodeId: EntityId | null;
  } {
    const branchEdges = this.outgoing.get(node.id) ?? [];
    if (branchEdges.length < 2) {
      throw new CompileValidationError(
        `Parallel 节点 ${node.id} 至少需要 2 条分支出边（当前 ${branchEdges.length} 条）`,
        [],
        node.id,
      );
    }
    const joinId = this.findJoinForParallel(node);
    const branchTasks: WorkflowTask[][] = [];
    for (const edge of branchEdges) {
      const compiled = this.compileSequence(edge.target, new Set<EntityId>([joinId]));
      if (compiled.nextNodeId !== joinId) {
        throw new CompileValidationError(
          `Parallel 节点 ${node.id} 的分支 ${edge.target} 未汇聚到 Join 节点 ${joinId}`,
          [],
          node.id,
        );
      }
      if (compiled.tasks.length === 0) {
        throw new CompileValidationError(
          `Parallel 节点 ${node.id} 的分支 ${edge.target} 不能直接连到 Join，分支内至少需要一个节点`,
          [],
          node.id,
        );
      }
      branchTasks.push(compiled.tasks);
    }

    const joinNode = this.requireNode(joinId);
    const joinConfig = this.business.nodes[joinId];
    if (!joinConfig || joinConfig.kind !== 'join') {
      throw new CompileValidationError(`Join 节点 ${joinId} 缺少业务配置`, [], joinId);
    }
    if (joinConfig.waitFor === 'any') {
      throw new CompileValidationError(
        `Join 节点 ${joinId} 的 waitFor=any 暂不支持：Conductor 原生 JOIN 仅支持等待全部分支完成`,
        [],
        joinId,
      );
    }
    const joinSchemaIssues = validateSchemaDefinition(joinConfig.outputSchema ?? []);
    if (joinSchemaIssues.length > 0) {
      throw new CompileValidationError(
        `Join 节点 ${joinId} 输出约定不合法`,
        joinSchemaIssues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
        joinId,
      );
    }
    const joinMappings = joinConfig.outputMappings ?? [];
    const joinSetVarInputs: Record<string, JsonValue> = {};
    if (joinMappings.length > 0) {
      const joinAllowedTokens = getJoinBranchVariables(
        this.canvas,
        this.business,
        joinId,
      ).map((variable) => variable.token);
      const seenJoinNames = new Set<string>();
      for (const mapping of joinMappings) {
        if (seenJoinNames.has(mapping.name)) {
          throw new CompileValidationError(
            `Join 节点 ${joinId} 存在重复汇聚输出字段: ${mapping.name}`,
            [],
            joinId,
          );
        }
        seenJoinNames.add(mapping.name);
        const invalidRefs = findInvalidReferences(mapping.value, joinAllowedTokens);
        if (invalidRefs.length > 0) {
          throw new CompileValidationError(
            `Join 节点 ${joinId} 汇聚输出 ${mapping.name} 引用了不可见变量: ${invalidRefs.join(', ')}`,
            invalidRefs,
            joinId,
          );
        }
        const varKey = toJoinOutputVariableKey(joinId, mapping.name);
        joinSetVarInputs[varKey] = toJsonValue(mapping.value);
        this.tokenRewrites.outputMap.set(
          `${joinId}.output.${mapping.name}`,
          `workflow.variables.${varKey}`,
        );
      }
    }

    this.visited.add(joinId);
    const joinOn = branchTasks.map((tasks) => String(tasks[tasks.length - 1].taskReferenceName));
    const forkTask: WorkflowTask = {
      name: node.id,
      taskReferenceName: node.id,
      type: 'FORK_JOIN',
      description: node.label,
      forkTasks: branchTasks,
    };
    const joinTask: WorkflowTask = {
      name: joinNode.id,
      taskReferenceName: joinNode.id,
      type: 'JOIN',
      description: joinNode.label,
      joinOn,
    };
    const emitted: WorkflowTask[] = [forkTask, joinTask];
    if (Object.keys(joinSetVarInputs).length > 0) {
      emitted.push({
        name: `${joinNode.id}__merge_outputs`,
        taskReferenceName: `${joinNode.id}__merge_outputs`,
        type: 'SET_VARIABLE',
        description: `${joinNode.label} · 汇聚输出映射`,
        inputParameters: joinSetVarInputs,
      });
    }
    const afterId = this.singleSuccessor(joinId, 'Join');
    return { tasks: emitted, nextNodeId: afterId };
  }

  private createRuleCompiler(): {
    inputParameters: Record<string, JsonValue>;
    ruleJs: (rule: ConditionRule) => string;
  } {
    const inputParameters: Record<string, JsonValue> = {};
    const tokenKey = new Map<string, string>();
    const operandJs = (expr: ValueExpr): string => {
      if (expr.kind === 'literal') {
        return JSON.stringify(expr.value);
      }
      const token = compileStructuredRef(expr);
      const existing = tokenKey.get(token);
      if (existing) return `$.${existing}`;
      const key = `p${tokenKey.size}`;
      tokenKey.set(token, key);
      inputParameters[key] = token;
      return `$.${key}`;
    };
    const opJs = (operand: ConditionOperand): string => {
      const left = operandJs(operand.left);
      const right = operand.right ? operandJs(operand.right) : '';
      switch (operand.operator) {
        case 'eq':
          return `(${left} === ${right})`;
        case 'neq':
          return `(${left} !== ${right})`;
        case 'gt':
          return `(${left} > ${right})`;
        case 'gte':
          return `(${left} >= ${right})`;
        case 'lt':
          return `(${left} < ${right})`;
        case 'lte':
          return `(${left} <= ${right})`;
        case 'contains':
          return `((Array.isArray(${left}) && ${left}.indexOf(${right}) >= 0) || (typeof ${left} === 'string' && ${left}.indexOf(${right}) >= 0))`;
        case 'notContains':
          return `!((Array.isArray(${left}) && ${left}.indexOf(${right}) >= 0) || (typeof ${left} === 'string' && ${left}.indexOf(${right}) >= 0))`;
        case 'isEmpty':
          return `(${left} === null || ${left} === undefined || ${left} === '' || (Array.isArray(${left}) && ${left}.length === 0) || (typeof ${left} === 'object' && !Array.isArray(${left}) && Object.keys(${left}).length === 0))`;
        case 'isNotEmpty':
          return `!(${left} === null || ${left} === undefined || ${left} === '' || (Array.isArray(${left}) && ${left}.length === 0) || (typeof ${left} === 'object' && !Array.isArray(${left}) && Object.keys(${left}).length === 0))`;
        case 'in':
          return `(Array.isArray(${right}) && ${right}.indexOf(${left}) >= 0)`;
        case 'notIn':
          return `!(Array.isArray(${right}) && ${right}.indexOf(${left}) >= 0)`;
      }
    };
    const ruleJs = (rule: ConditionRule): string => {
      const parts = rule.conditions.map((condition) => opJs(condition));
      return rule.combinator === 'all' ? `(${parts.join(' && ')})` : `(${parts.join(' || ')})`;
    };
    return { inputParameters, ruleJs };
  }

  private compileLoop(
    node: CanvasNode,
    config: Extract<BusinessNodeConfig, { kind: 'loop' }>,
  ): { tasks: WorkflowTask[]; nextNodeId: EntityId | null } {
    const edges = this.outgoing.get(node.id) ?? [];
    const bodyEdges: CanvasEdge[] = [];
    const exitEdges: CanvasEdge[] = [];
    for (const edge of edges) {
      const inside = this.isDescendantOf(edge.target, node.id);
      if (edge.sourceHandle === 'body') {
        if (!inside) {
          throw new CompileValidationError(
            `Loop 节点 ${node.id} 的循环体入口 ${edge.target} 必须属于该循环作用域（parentId=${node.id}）`,
            [],
            node.id,
          );
        }
        bodyEdges.push(edge);
      } else if (edge.sourceHandle === 'next') {
        exitEdges.push(edge);
      } else if (!edge.sourceHandle && inside) {
        bodyEdges.push(edge);
      } else {
        exitEdges.push(edge);
      }
    }
    if (bodyEdges.length !== 1) {
      throw new CompileValidationError(
        `Loop 节点 ${node.id} 必须且只能有一条循环体入口边（当前 ${bodyEdges.length} 条）`,
        [],
        node.id,
      );
    }
    if (exitEdges.length !== 1) {
      throw new CompileValidationError(
        `Loop 节点 ${node.id} 必须且只能有一条退出路径边（当前 ${exitEdges.length} 条）`,
        [],
        node.id,
      );
    }
    if (!exitEdges[0].target) {
      throw new CompileValidationError(`Loop 节点 ${node.id} 缺少退出目标`, [], node.id);
    }

    const loopSchemaIssues = validateSchemaDefinition(config.outputSchema ?? []);
    if (loopSchemaIssues.length > 0) {
      throw new CompileValidationError(
        `Loop 节点 ${node.id} 输出约定不合法`,
        loopSchemaIssues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
        node.id,
      );
    }

    const upstreamAllowedTokens = this.allowedTokens(node.id);
    const bodyAllowedTokens = getLoopBodyVariables(this.canvas, this.business, node.id).map(
      (variable) => variable.token,
    );

    const loopVariables = config.variables ?? [];
    const varNames = new Set<string>();
    for (const variable of loopVariables) {
      if (varNames.has(variable.name)) {
        throw new CompileValidationError(
          `Loop 节点 ${node.id} 存在重复循环变量名: ${variable.name}`,
          [],
          node.id,
        );
      }
      varNames.add(variable.name);
      if (variable.initialValue !== undefined) {
        const invalid = findInvalidReferences(variable.initialValue, upstreamAllowedTokens);
        if (invalid.length > 0) {
          throw new CompileValidationError(
            `Loop 节点 ${node.id} 变量 ${variable.name} 的初始值引用了不可见变量: ${invalid.join(', ')}`,
            invalid,
            node.id,
          );
        }
      }
      if (variable.updateValue !== undefined) {
        const invalid = findInvalidReferences(variable.updateValue, bodyAllowedTokens);
        if (invalid.length > 0) {
          throw new CompileValidationError(
            `Loop 节点 ${node.id} 变量 ${variable.name} 的更新来源引用了不可见变量: ${invalid.join(', ')}`,
            invalid,
            node.id,
          );
        }
      }
      this.tokenRewrites.varMap.set(
        `${node.id}.vars.${variable.name}`,
        `workflow.variables.${toLoopVariableKey(node.id, variable.name)}`,
      );
    }

    const outputMappings = config.outputMappings ?? [];
    const outputNames = new Set<string>();
    for (const mapping of outputMappings) {
      if (outputNames.has(mapping.name)) {
        throw new CompileValidationError(
          `Loop 节点 ${node.id} 存在重复输出映射字段: ${mapping.name}`,
          [],
          node.id,
        );
      }
      outputNames.add(mapping.name);
      const invalid = findInvalidReferences(mapping.value, bodyAllowedTokens);
      if (invalid.length > 0) {
        throw new CompileValidationError(
          `Loop 节点 ${node.id} 输出映射 ${mapping.name} 引用了不可见变量: ${invalid.join(', ')}`,
          invalid,
          node.id,
        );
      }
      this.tokenRewrites.outputMap.set(
        `${node.id}.output.${mapping.name}`,
        `workflow.variables.${toLoopOutputVariableKey(node.id, mapping.name)}`,
      );
    }

    const hasVariables = loopVariables.length > 0;
    const hasOutputMappings = outputMappings.length > 0;
    const hasStructuredExit = config.mode === 'condition' && config.exitCondition !== undefined;
    const failOnExceed = hasStructuredExit && (config.onMaxIterationsExceeded ?? 'fail') === 'fail';
    const evalTaskRef = `loop_eval_${node.id}`;
    const exitMetVarKey = toLoopExitMetVariableKey(node.id);

    let loopCondition: string;
    let items: string | undefined;
    let evalExitTask: WorkflowTask | null = null;

    if (config.mode === 'collection') {
      if (!config.collection || !config.collection.trim()) {
        throw new CompileValidationError(`Loop 节点 ${node.id} 的集合遍历模式缺少集合输入`, [], node.id);
      }
      const invalid = findInvalidReferences(config.collection, upstreamAllowedTokens);
      if (invalid.length > 0) {
        throw new CompileValidationError(
          `Loop 节点 ${node.id} 的集合输入引用了不可见变量: ${invalid.join(', ')}`,
          invalid,
          node.id,
        );
      }
      items = config.collection;
      loopCondition = `(function () { return $.${node.id}['iteration'] < ${config.maxIterations}; })()`;
    } else if (hasStructuredExit && config.exitCondition) {
      const invalid = findInvalidReferences(config.exitCondition, bodyAllowedTokens);
      if (invalid.length > 0) {
        throw new CompileValidationError(
          `Loop 节点 ${node.id} 的退出条件引用了不可见变量: ${invalid.join(', ')}`,
          invalid,
          node.id,
        );
      }
      const { inputParameters: evalInputs, ruleJs } = this.createRuleCompiler();
      const predicateJs = ruleJs(config.exitCondition);
      evalExitTask = {
        name: evalTaskRef,
        taskReferenceName: evalTaskRef,
        type: 'INLINE',
        description: `${node.label} · 退出条件判断`,
        inputParameters: {
          evaluatorType: 'graaljs',
          expression: `(function () { return { exitMet: Boolean(${predicateJs}) }; })()`,
          ...evalInputs,
        },
      };
      loopCondition = `(function () { if ($.${node.id}['iteration'] >= ${config.maxIterations}) { return false; } return !Boolean($.${evalTaskRef}['result']['exitMet']); })()`;
    } else {
      if (!config.condition || !config.condition.trim()) {
        throw new CompileValidationError(`Loop 节点 ${node.id} 的条件循环模式缺少退出条件`, [], node.id);
      }
      loopCondition = `(function () { if ($.${node.id}['iteration'] >= ${config.maxIterations}) { return false; } return Boolean(${config.condition}); })()`;
    }

    const compiledBody = this.compileSequence(bodyEdges[0].target, new Set<EntityId>([node.id]));
    if (compiledBody.nextNodeId !== node.id) {
      throw new CompileValidationError(
        `Loop 节点 ${node.id} 的循环体必须回连到 Loop 节点形成闭环`,
        [],
        node.id,
      );
    }
    if (compiledBody.tasks.length === 0) {
      throw new CompileValidationError(`Loop 节点 ${node.id} 的循环体不能为空`, [], node.id);
    }

    const emittedTasks: WorkflowTask[] = [];

    // 1. 进入循环前通过原生 SET_VARIABLE 初始化循环变量、输出槽位与退出标记
    if (hasVariables || hasOutputMappings || hasStructuredExit) {
      const initInputs: Record<string, JsonValue> = {};
      for (const variable of loopVariables) {
        initInputs[toLoopVariableKey(node.id, variable.name)] =
          variable.initialValue !== undefined
            ? toJsonValue(variable.initialValue)
            : defaultInitialValueForType(variable.type);
      }
      for (const mapping of outputMappings) {
        initInputs[toLoopOutputVariableKey(node.id, mapping.name)] = null;
      }
      if (hasStructuredExit) {
        initInputs[exitMetVarKey] = false;
      }
      // 注意：referenceTaskName 不能以 `${node.id}__` 开头，否则 Conductor 3.34.12 的 DO_WHILE 会将其误判为循环内部任务而卡在 iteration=0
      emittedTasks.push({
        name: `loop_init_${node.id}`,
        taskReferenceName: `loop_init_${node.id}`,
        type: 'SET_VARIABLE',
        description: `${node.label} · 初始化循环变量`,
        inputParameters: initInputs,
      });
    }

    // 2. 循环体任务 + 退出条件评估（INLINE）+ 每轮变量与输出更新（SET_VARIABLE）
    const loopOverTasks: WorkflowTask[] = [...compiledBody.tasks];
    if (evalExitTask) {
      loopOverTasks.push(evalExitTask);
    }
    if (hasVariables || hasOutputMappings || hasStructuredExit) {
      const updateInputs: Record<string, JsonValue> = {};
      for (const variable of loopVariables) {
        if (variable.updateValue !== undefined) {
          updateInputs[toLoopVariableKey(node.id, variable.name)] = toJsonValue(
            variable.updateValue,
          );
        }
      }
      for (const mapping of outputMappings) {
        updateInputs[toLoopOutputVariableKey(node.id, mapping.name)] = toJsonValue(mapping.value);
      }
      if (hasStructuredExit) {
        updateInputs[exitMetVarKey] = `\${${evalTaskRef}.output.result.exitMet}`;
      }
      if (Object.keys(updateInputs).length > 0) {
        loopOverTasks.push({
          name: `loop_update_${node.id}`,
          taskReferenceName: `loop_update_${node.id}`,
          type: 'SET_VARIABLE',
          description: `${node.label} · 更新跨轮变量与输出`,
          inputParameters: updateInputs,
        });
      }
    }

    const doWhileTask: WorkflowTask = {
      name: node.id,
      taskReferenceName: node.id,
      type: 'DO_WHILE',
      description: node.label,
      loopCondition,
      loopOver: loopOverTasks,
      ...(items !== undefined ? { items } : {}),
    };
    emittedTasks.push(doWhileTask);

    // 3. 达到最大次数仍未满足退出条件时，通过 Conductor 原生 SWITCH + TERMINATE 终止并标记失败
    if (failOnExceed) {
      emittedTasks.push({
        name: `loop_guard_${node.id}`,
        taskReferenceName: `loop_guard_${node.id}`,
        type: 'SWITCH',
        description: `${node.label} · 退出条件校验`,
        evaluatorType: 'javascript',
        inputParameters: {
          exitMet: `\${workflow.variables.${exitMetVarKey}}`,
        },
        expression: "(function () { return $.exitMet === true ? 'passed' : 'exceeded'; })()",
        decisionCases: {
          passed: [],
          exceeded: [
            {
              name: `loop_exceeded_${node.id}`,
              taskReferenceName: `loop_exceeded_${node.id}`,
              type: 'TERMINATE',
              description: `${node.label} · 达到最大循环次数未通过`,
              inputParameters: {
                terminationStatus: 'FAILED',
                terminationReason: `循环「${node.label}」达到最大次数（${config.maxIterations} 轮）仍未满足退出条件，流程已终止`,
              },
            },
          ],
        },
        defaultCase: [],
      });
    }

    return { tasks: emittedTasks, nextNodeId: exitEdges[0].target };
  }

  private singleSuccessor(nodeId: EntityId, label: string): EntityId {
    const edges = this.outgoing.get(nodeId) ?? [];
    if (edges.length !== 1) {
      throw new CompileValidationError(
        `${label} 节点 ${nodeId} 必须且只能有一条出边（当前 ${edges.length} 条）`,
        [],
        nodeId,
      );
    }
    return edges[0].target;
  }

  private findJoinForParallel(parallelNode: CanvasNode): EntityId {
    const branchEdges = this.outgoing.get(parallelNode.id) ?? [];
    const reachable = branchEdges.map((edge) => this.reachableJoinDistances(edge.target));
    const first = reachable[0];
    const common = Array.from(first.keys()).filter((joinId) =>
      reachable.every((map) => map.has(joinId)),
    );
    if (common.length === 0) {
      throw new CompileValidationError(
        `Parallel 节点 ${parallelNode.id} 的分支必须汇聚到同一个 Join 节点`,
        [],
        parallelNode.id,
      );
    }
    common.sort((a, b) => {
      const maxA = Math.max(...reachable.map((map) => map.get(a) ?? Number.MAX_SAFE_INTEGER));
      const maxB = Math.max(...reachable.map((map) => map.get(b) ?? Number.MAX_SAFE_INTEGER));
      if (maxA !== maxB) return maxA - maxB;
      return (this.order.get(a) ?? 0) - (this.order.get(b) ?? 0);
    });
    return common[0];
  }

  private reachableJoinDistances(startId: EntityId): Map<EntityId, number> {
    const distances = new Map<EntityId, number>();
    const queue: Array<{ id: EntityId; depth: number }> = [{ id: startId, depth: 0 }];
    const seen = new Set<EntityId>();
    while (queue.length > 0) {
      const item = queue.shift()!;
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      const node = this.nodes.get(item.id);
      if (!node) continue;
      if (node.kind === 'join') {
        distances.set(node.id, item.depth);
        continue;
      }
      for (const edge of this.outgoing.get(item.id) ?? []) {
        if (!seen.has(edge.target)) {
          queue.push({ id: edge.target, depth: item.depth + 1 });
        }
      }
    }
    return distances;
  }

  private computeMergeNode(conditionId: EntityId): EntityId {
    const pdom = this.getPostDominators();
    const conditionPdom = pdom.get(conditionId);
    if (!conditionPdom) {
      throw new CompileValidationError(`无法分析条件节点 ${conditionId} 的分支汇聚`, [], conditionId);
    }
    const candidates = Array.from(conditionPdom).filter((id) => id !== conditionId);
    if (candidates.length === 0) {
      throw new CompileValidationError(
        `条件节点 ${conditionId} 的分支未汇聚到可执行节点（请确保所有分支最终到达 End）`,
        [],
        conditionId,
      );
    }
    candidates.sort((a, b) => {
      const sizeDiff = (pdom.get(b)?.size ?? 0) - (pdom.get(a)?.size ?? 0);
      if (sizeDiff !== 0) return sizeDiff;
      return (this.order.get(a) ?? 0) - (this.order.get(b) ?? 0);
    });
    return candidates[0];
  }

  private getPostDominators(): Map<EntityId, Set<EntityId>> {
    if (this.postDominatorsCache) return this.postDominatorsCache;
    const allIds = this.canvas.nodes.map((node) => node.id);
    const pdom = new Map<EntityId, Set<EntityId>>();
    for (const id of allIds) {
      pdom.set(id, id === this.endId ? new Set([id]) : new Set(allIds));
    }
    const maxPasses = allIds.length * allIds.length + allIds.length;
    for (let pass = 0; pass < maxPasses; pass += 1) {
      let changed = false;
      for (const id of allIds) {
        if (id === this.endId) continue;
        const targets = (this.outgoing.get(id) ?? []).map((edge) => edge.target);
        const next = new Set<EntityId>();
        if (targets.length === 0) {
          next.add(id);
        } else {
          let intersection: Set<EntityId> | null = null;
          for (const target of targets) {
            const targetSet = pdom.get(target) ?? new Set<EntityId>();
            if (intersection === null) {
              intersection = new Set<EntityId>(targetSet);
            } else {
              const filtered = new Set<EntityId>();
              for (const item of intersection) {
                if (targetSet.has(item)) filtered.add(item);
              }
              intersection = filtered;
            }
          }
          next.add(id);
          for (const item of intersection ?? []) next.add(item);
        }
        const current = pdom.get(id)!;
        if (current.size !== next.size || Array.from(next).some((item) => !current.has(item))) {
          pdom.set(id, next);
          changed = true;
        }
      }
      if (!changed) break;
    }
    this.postDominatorsCache = pdom;
    return pdom;
  }

  private isDescendantOf(nodeId: EntityId, ancestorId: EntityId): boolean {
    let current = this.nodes.get(nodeId);
    const guard = new Set<EntityId>();
    while (current?.parentId) {
      if (current.parentId === ancestorId) return true;
      if (guard.has(current.parentId)) return false;
      guard.add(current.parentId);
      current = this.nodes.get(current.parentId);
    }
    return false;
  }

  private allowedTokens(nodeId: EntityId): string[] {
    return (this.visibility[nodeId] ?? []).map((variable) => variable.token);
  }

  private requireNode(nodeId: EntityId): CanvasNode {
    const node = this.nodes.get(nodeId);
    if (!node) {
      throw new CompileValidationError(`节点不存在: ${nodeId}`, [], nodeId);
    }
    return node;
  }
}

function validateDraftAlignment(
  canvas: EditorCanvasDocument,
  business: WorkbenchBusinessConfig,
): void {
  const ids = new Set<EntityId>();
  for (const node of canvas.nodes) {
    if (ids.has(node.id)) {
      throw new CompileValidationError(`节点 id 重复: ${node.id}`, [], node.id);
    }
    ids.add(node.id);
  }
  for (const node of canvas.nodes) {
    const config = business.nodes[node.id];
    if (!config) {
      throw new CompileValidationError(`节点 ${node.id} 缺少业务配置`, [], node.id);
    }
    if (config.kind !== node.kind) {
      throw new CompileValidationError(
        `节点 ${node.id} 类型不一致：画布为 ${node.kind}，业务配置为 ${config.kind}`,
        [],
        node.id,
      );
    }
  }
  for (const nodeId of Object.keys(business.nodes)) {
    if (!ids.has(nodeId)) {
      throw new CompileValidationError(`业务配置引用了不存在的节点: ${nodeId}`, [], nodeId);
    }
  }
}

function defaultInitialValueForType(type: SchemaFieldType): JsonValue {
  switch (type) {
    case 'number':
      return 0;
    case 'boolean':
      return false;
    case 'array':
      return [];
    case 'object':
      return {};
    default:
      return '';
  }
}

const TEMPLATE_TOKEN_PATTERN = /\$\{([^}]+)\}/g;

function rewriteLoopTokensInString(input: string, rewrites: LoopTokenRewrites): string {
  if (rewrites.varMap.size === 0 && rewrites.outputMap.size === 0) {
    return input;
  }
  return input.replace(TEMPLATE_TOKEN_PATTERN, (fullMatch, rawInner: string) => {
    const expr = rawInner.trim();
    for (const [prefix, target] of rewrites.varMap.entries()) {
      if (expr === prefix) return `\${${target}}`;
      if (expr.startsWith(`${prefix}.`)) {
        return `\${${target}${expr.slice(prefix.length)}}`;
      }
    }
    for (const [prefix, target] of rewrites.outputMap.entries()) {
      if (expr === prefix) return `\${${target}}`;
      if (expr.startsWith(`${prefix}.`)) {
        return `\${${target}${expr.slice(prefix.length)}}`;
      }
    }
    return fullMatch;
  });
}

function rewriteLoopTokensInValue(value: unknown, rewrites: LoopTokenRewrites): unknown {
  if (rewrites.varMap.size === 0 && rewrites.outputMap.size === 0) {
    return value;
  }
  if (typeof value === 'string') {
    return rewriteLoopTokensInString(value, rewrites);
  }
  if (Array.isArray(value)) {
    return value.map((item) => rewriteLoopTokensInValue(item, rewrites));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out[key] = rewriteLoopTokensInValue(entry, rewrites);
    }
    return out;
  }
  return value;
}

/** 保证进入 Conductor 定义的值严格可 JSON 序列化，剔除 undefined */
function toJsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

export type { SchemaField };
