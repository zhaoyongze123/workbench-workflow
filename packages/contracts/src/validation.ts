import {
  CompileValidationError,
  UnsupportedCompileFeatureError,
  compileWorkflowDraft,
} from './compiler.js';
import {
  businessConfigSchema,
  type WorkbenchBusinessConfig,
} from './business.js';
import {
  editorCanvasDocumentSchema,
  type EditorCanvasDocument,
} from './canvas.js';
import { compileStructuredRef, findInvalidReferences, type ConditionRule, type ValueExpr } from './refs.js';
import { validateSchemaDefinition } from './schema.js';
import {
  computeVariableVisibility,
  getConditionBranchVariables,
  getJoinBranchVariables,
  getLoopBodyVariables,
  type VisibleVariable,
} from './visibility.js';

export type ValidationSeverity = 'error' | 'warning';

export interface WorkflowValidationIssue {
  severity: ValidationSeverity;
  code: string;
  message: string;
  nodeId?: string;
  edgeId?: string;
}

export interface WorkflowValidationResult {
  valid: boolean;
  issues: WorkflowValidationIssue[];
}

/**
 * 前后端共享的权威草稿校验器：
 * - 阻断项（error）与提醒项（warning）分开，支持点击直达对应节点；
 * - 最终统一调用真实编译器 compileWorkflowDraft 兜底，保证界面实时校验与后端发布结果 100% 一致。
 */
export function validateWorkflowDraft(input: {
  workflowId: string;
  canvas: EditorCanvasDocument;
  business: WorkbenchBusinessConfig;
}): WorkflowValidationResult {
  const issues: WorkflowValidationIssue[] = [];

  const canvasResult = editorCanvasDocumentSchema.safeParse(input.canvas);
  if (!canvasResult.success) {
    for (const issue of canvasResult.error.issues) {
      issues.push({
        severity: 'error',
        code: 'INVALID_CANVAS',
        message: `${issue.path.join('.')}: ${issue.message}`,
      });
    }
    return { valid: false, issues };
  }
  const businessResult = businessConfigSchema.safeParse(input.business);
  if (!businessResult.success) {
    for (const issue of businessResult.error.issues) {
      const nodeId =
        issue.path[0] === 'nodes' && typeof issue.path[1] === 'string'
          ? issue.path[1]
          : undefined;
      issues.push({
        severity: 'error',
        code: 'INVALID_BUSINESS_CONFIG',
        message: `${issue.path.join('.')}: ${issue.message}`,
        ...(nodeId ? { nodeId } : {}),
      });
    }
    return { valid: false, issues };
  }

  const canvas = canvasResult.data;
  const business = businessResult.data;

  const nodeById = new Map(canvas.nodes.map((node) => [node.id, node]));
  const displayName = (nodeId: string) =>
    nodeById.get(nodeId)?.label?.trim() || nodeId;

  for (const node of canvas.nodes) {
    const config = business.nodes[node.id];
    if (!config) {
      issues.push({
        severity: 'error',
        code: 'MISSING_NODE_CONFIG',
        message: `步骤「${displayName(node.id)}」缺少业务配置`,
        nodeId: node.id,
      });
      continue;
    }
    if (config.kind !== node.kind) {
      issues.push({
        severity: 'error',
        code: 'NODE_KIND_MISMATCH',
        message: `步骤「${displayName(node.id)}」类型与配置不一致`,
        nodeId: node.id,
      });
    }
  }
  for (const nodeId of Object.keys(business.nodes)) {
    if (!nodeById.has(nodeId)) {
      issues.push({
        severity: 'error',
        code: 'ORPHAN_BUSINESS_CONFIG',
        message: `存在未关联画布节点的残留配置: ${nodeId}`,
        nodeId,
      });
    }
  }

  // 起止节点唯一性
  const startNodes = canvas.nodes.filter((node) => node.kind === 'start');
  const endNodes = canvas.nodes.filter((node) => node.kind === 'end');
  if (startNodes.length === 0) {
    issues.push({
      severity: 'error',
      code: 'MISSING_START',
      message: '工作流必须包含一个开始节点',
    });
  } else if (startNodes.length > 1) {
    for (const node of startNodes.slice(1)) {
      issues.push({
        severity: 'error',
        code: 'MULTIPLE_START',
        message: `工作流只能包含一个开始节点，请移除多余的「${displayName(node.id)}」`,
        nodeId: node.id,
      });
    }
  }
  if (endNodes.length === 0) {
    issues.push({
      severity: 'error',
      code: 'MISSING_END',
      message: '工作流必须包含一个结束节点',
    });
  } else if (endNodes.length > 1) {
    for (const node of endNodes.slice(1)) {
      issues.push({
        severity: 'error',
        code: 'MULTIPLE_END',
        message: `工作流只能包含一个结束节点，请移除多余的「${displayName(node.id)}」`,
        nodeId: node.id,
      });
    }
  }

  // 连线基础合法性
  const outgoingEdges = new Map<string, typeof canvas.edges>();
  for (const node of canvas.nodes) outgoingEdges.set(node.id, []);
  for (const edge of canvas.edges) {
    if (!nodeById.has(edge.source) || !nodeById.has(edge.target)) {
      issues.push({
        severity: 'error',
        code: 'INVALID_EDGE',
        message: '存在引用了已删除节点的连线',
        edgeId: edge.id,
        ...(nodeById.has(edge.source)
          ? { nodeId: edge.source }
          : nodeById.has(edge.target)
            ? { nodeId: edge.target }
            : {}),
      });
      continue;
    }
    if (edge.source === edge.target) {
      issues.push({
        severity: 'error',
        code: 'SELF_LOOP_EDGE',
        message: `「${displayName(edge.source)}」不能直接连接到自身`,
        edgeId: edge.id,
        nodeId: edge.source,
      });
      continue;
    }
    outgoingEdges.get(edge.source)?.push(edge);
  }

  let visibility: ReturnType<typeof computeVariableVisibility> = {};
  try {
    visibility = computeVariableVisibility(canvas, business);
  } catch {
    // 拓扑尚不完整时由后续具体问题提示
  }

  // 逐节点业务规则校验
  for (const node of canvas.nodes) {
    const config = business.nodes[node.id];
    const name = displayName(node.id);
    if (!node.label.trim()) {
      issues.push({
        severity: 'warning',
        code: 'EMPTY_NODE_LABEL',
        message: `节点 ${node.id} 尚未设置步骤名称`,
        nodeId: node.id,
      });
    }
    if (!config || config.kind !== node.kind) continue;

    if (config.kind === 'start') {
      const schemaIssues = validateSchemaDefinition(config.inputSchema);
      for (const issue of schemaIssues) {
        issues.push({
          severity: 'error',
          code: 'INVALID_INPUT_SCHEMA',
          message: `开始节点启动参数不合法：${issue.path.join('.') || '字段'} ${issue.message}`,
          nodeId: node.id,
        });
      }
      if (config.inputSchema.length === 0) {
        issues.push({
          severity: 'warning',
          code: 'EMPTY_INPUT_SCHEMA',
          message: '开始节点尚未声明启动参数，运行时仅能传入空对象',
          nodeId: node.id,
        });
      }
    }

    if (config.kind === 'agent') {
      if (!config.agentCode.trim()) {
        issues.push({
          severity: 'error',
          code: 'MISSING_AGENT_CODE',
          message: `「${name}」尚未选择执行智能体`,
          nodeId: node.id,
        });
      }
      if (!config.instruction.trim()) {
        issues.push({
          severity: 'error',
          code: 'MISSING_INSTRUCTION',
          message: `「${name}」尚未填写任务指令`,
          nodeId: node.id,
        });
      }
      const schemaIssues = validateSchemaDefinition(config.outputSchema ?? []);
      for (const issue of schemaIssues) {
        issues.push({
          severity: 'error',
          code: 'INVALID_OUTPUT_SCHEMA',
          message: `「${name}」输出结果定义不合法：${issue.path.join('.') || '字段'} ${issue.message}`,
          nodeId: node.id,
        });
      }
      const allowedTokens = (visibility[node.id] ?? []).map(
        (variable) => variable.token,
      );
      const invalidReferences = findInvalidReferences(
        { instruction: config.instruction, inputs: config.inputs ?? {} },
        allowedTokens,
      );
      for (const token of invalidReferences) {
        issues.push({
          severity: 'error',
          code: 'INVALID_VARIABLE_REFERENCE',
          message: `「${name}」引用了当前不可用的变量 ${token}`,
          nodeId: node.id,
        });
      }
      if ((config.outputSchema ?? []).length === 0) {
        issues.push({
          severity: 'warning',
          code: 'EMPTY_AGENT_OUTPUT_SCHEMA',
          message: `「${name}」尚未声明输出结果字段，下游无法直接点选其输出`,
          nodeId: node.id,
        });
      }
    }

    if (config.kind === 'end') {
      const names = new Set<string>();
      const allowedTokens = (visibility[node.id] ?? []).map(
        (variable) => variable.token,
      );
      for (const mapping of config.outputs) {
        if (names.has(mapping.name)) {
          issues.push({
            severity: 'error',
            code: 'DUPLICATE_OUTPUT_NAME',
            message: `最终输出字段名重复：${mapping.name}`,
            nodeId: node.id,
          });
        }
        names.add(mapping.name);
        const invalidReferences = findInvalidReferences(
          mapping.value,
          allowedTokens,
        );
        for (const token of invalidReferences) {
          issues.push({
            severity: 'error',
            code: 'INVALID_VARIABLE_REFERENCE',
            message: `最终输出「${mapping.name}」引用了不可用变量 ${token}`,
            nodeId: node.id,
          });
        }
      }
      if (config.outputs.length === 0) {
        issues.push({
          severity: 'warning',
          code: 'EMPTY_END_OUTPUTS',
          message: '结束节点未配置最终输出字段，运行结果将仅返回引擎默认输出',
          nodeId: node.id,
        });
      }
    }

    if (config.kind === 'condition') {
      const condVisible = visibility[node.id] ?? [];
      const allowedTokens = condVisible.map((variable) => variable.token);
      const branchIds = new Set<string>();
      const outEdges = outgoingEdges.get(node.id) ?? [];
      for (const branch of config.branches) {
        if (branchIds.has(branch.id)) {
          issues.push({
            severity: 'error',
            code: 'DUPLICATE_BRANCH_ID',
            message: `「${name}」存在重复分支标识`,
            nodeId: node.id,
          });
        }
        branchIds.add(branch.id);
        if (branch.id !== config.defaultBranchId) {
          const invalidReferences = findInvalidReferences(
            branch.rule,
            allowedTokens,
          );
          for (const token of invalidReferences) {
            issues.push({
              severity: 'error',
              code: 'INVALID_VARIABLE_REFERENCE',
              message: `条件分支「${branch.label}」引用了不可用变量 ${token}`,
              nodeId: node.id,
            });
          }
          for (const typeIssue of checkConditionRuleTypeCompatibility(
            branch.rule,
            condVisible,
          )) {
            issues.push({
              severity: 'error',
              code: 'INCOMPATIBLE_CONDITION_TYPE',
              message: `条件分支「${branch.label}」${typeIssue}`,
              nodeId: node.id,
            });
          }
        }
        if ((branch.outputMappings ?? []).length > 0) {
          const branchAllowed = getConditionBranchVariables(
            canvas,
            business,
            node.id,
            branch.id,
          ).map((variable) => variable.token);
          const seenBranchOutputs = new Set<string>();
          for (const mapping of branch.outputMappings ?? []) {
            if (seenBranchOutputs.has(mapping.name)) {
              issues.push({
                severity: 'error',
                code: 'DUPLICATE_CONDITION_OUTPUT',
                message: `条件分支「${branch.label}」存在重复归一化输出字段：${mapping.name}`,
                nodeId: node.id,
              });
            }
            seenBranchOutputs.add(mapping.name);
            for (const token of findInvalidReferences(
              mapping.value,
              branchAllowed,
            )) {
              issues.push({
                severity: 'error',
                code: 'INVALID_VARIABLE_REFERENCE',
                message: `条件分支「${branch.label}」输出映射「${mapping.label || mapping.name}」引用了不可用变量 ${token}`,
                nodeId: node.id,
              });
            }
          }
        }
        const connected = outEdges.some(
          (edge) => edge.sourceHandle === branch.id,
        );
        if (!connected) {
          issues.push({
            severity: 'error',
            code: 'UNCONNECTED_CONDITION_BRANCH',
            message: `条件分支「${branch.label}」尚未连接下游步骤`,
            nodeId: node.id,
          });
        }
      }
      if (config.defaultBranchId && !branchIds.has(config.defaultBranchId)) {
        issues.push({
          severity: 'error',
          code: 'INVALID_DEFAULT_BRANCH',
          message: `「${name}」的默认路径指向了不存在的分支`,
          nodeId: node.id,
        });
      }
      if (!config.defaultBranchId && config.branches.length > 0) {
        issues.push({
          severity: 'warning',
          code: 'MISSING_DEFAULT_BRANCH',
          message: `「${name}」未设置默认兜底路径，条件均不满足时将跳过全部业务分支直接继续`,
          nodeId: node.id,
        });
      }
    }

    if (config.kind === 'parallel') {
      const outEdges = outgoingEdges.get(node.id) ?? [];
      if (outEdges.length < 2) {
        issues.push({
          severity: 'error',
          code: 'PARALLEL_INSUFFICIENT_BRANCHES',
          message: `「${name}」至少需要 2 条并行分支（当前 ${outEdges.length} 条）`,
          nodeId: node.id,
        });
      }
    }

    if (config.kind === 'loop') {
      const upstreamAllowedTokens = (visibility[node.id] ?? []).map(
        (variable) => variable.token,
      );
      const bodyAllowedTokens = getLoopBodyVariables(canvas, business, node.id).map(
        (variable) => variable.token,
      );

      if (config.mode === 'collection' && !config.collection?.trim()) {
        issues.push({
          severity: 'error',
          code: 'MISSING_LOOP_COLLECTION',
          message: `「${name}」尚未选择要遍历的列表变量`,
          nodeId: node.id,
        });
      }
      if (
        config.mode === 'condition' &&
        !config.exitCondition &&
        !config.condition?.trim()
      ) {
        issues.push({
          severity: 'error',
          code: 'MISSING_LOOP_CONDITION',
          message: `「${name}」尚未设置退出条件`,
          nodeId: node.id,
        });
      }
      if (config.mode === 'collection' && config.collection) {
        for (const token of findInvalidReferences(
          config.collection,
          upstreamAllowedTokens,
        )) {
          issues.push({
            severity: 'error',
            code: 'INVALID_VARIABLE_REFERENCE',
            message: `「${name}」遍历列表引用了不可用变量 ${token}`,
            nodeId: node.id,
          });
        }
      }
      if (config.exitCondition) {
        const bodyVisible = getLoopBodyVariables(canvas, business, node.id);
        for (const token of findInvalidReferences(
          config.exitCondition,
          bodyAllowedTokens,
        )) {
          issues.push({
            severity: 'error',
            code: 'INVALID_VARIABLE_REFERENCE',
            message: `「${name}」退出条件引用了不可用变量 ${token}`,
            nodeId: node.id,
          });
        }
        for (const typeIssue of checkConditionRuleTypeCompatibility(
          config.exitCondition,
          bodyVisible,
        )) {
          issues.push({
            severity: 'error',
            code: 'INCOMPATIBLE_CONDITION_TYPE',
            message: `「${name}」退出条件${typeIssue}`,
            nodeId: node.id,
          });
        }
      }

      const loopVarNames = new Set<string>();
      for (const variable of config.variables ?? []) {
        if (loopVarNames.has(variable.name)) {
          issues.push({
            severity: 'error',
            code: 'DUPLICATE_LOOP_VARIABLE',
            message: `「${name}」存在重复循环变量名：${variable.name}`,
            nodeId: node.id,
          });
        }
        loopVarNames.add(variable.name);
        if (variable.initialValue !== undefined) {
          for (const token of findInvalidReferences(
            variable.initialValue,
            upstreamAllowedTokens,
          )) {
            issues.push({
              severity: 'error',
              code: 'INVALID_VARIABLE_REFERENCE',
              message: `「${name}」循环变量「${variable.label || variable.name}」的初始值引用了不可用变量 ${token}`,
              nodeId: node.id,
            });
          }
        }
        if (variable.updateValue !== undefined) {
          for (const token of findInvalidReferences(
            variable.updateValue,
            bodyAllowedTokens,
          )) {
            issues.push({
              severity: 'error',
              code: 'INVALID_VARIABLE_REFERENCE',
              message: `「${name}」循环变量「${variable.label || variable.name}」的每轮更新引用了不可用变量 ${token}`,
              nodeId: node.id,
            });
          }
        }
      }

      const loopOutputNames = new Set<string>();
      for (const mapping of config.outputMappings ?? []) {
        if (loopOutputNames.has(mapping.name)) {
          issues.push({
            severity: 'error',
            code: 'DUPLICATE_LOOP_OUTPUT',
            message: `「${name}」存在重复输出映射字段：${mapping.name}`,
            nodeId: node.id,
          });
        }
        loopOutputNames.add(mapping.name);
        for (const token of findInvalidReferences(
          mapping.value,
          bodyAllowedTokens,
        )) {
          issues.push({
            severity: 'error',
            code: 'INVALID_VARIABLE_REFERENCE',
            message: `「${name}」输出映射「${mapping.label || mapping.name}」引用了不可用变量 ${token}`,
            nodeId: node.id,
          });
        }
      }

      for (const issue of validateSchemaDefinition(config.outputSchema ?? [])) {
        issues.push({
          severity: 'error',
          code: 'INVALID_OUTPUT_SCHEMA',
          message: `「${name}」输出定义不合法：${issue.path.join('.') || '字段'} ${issue.message}`,
          nodeId: node.id,
        });
      }
    }

    if (config.kind === 'join') {
      if (config.waitFor === 'any') {
        issues.push({
          severity: 'error',
          code: 'UNSUPPORTED_JOIN_ANY',
          message:
            '并行汇合仅支持等待全部并行分支完成，请切回「等待全部分支完成」',
          nodeId: node.id,
        });
      }
      const joinBranchAllowed = getJoinBranchVariables(
        canvas,
        business,
        node.id,
      ).map((variable) => variable.token);
      const joinOutputNames = new Set<string>();
      for (const mapping of config.outputMappings ?? []) {
        if (joinOutputNames.has(mapping.name)) {
          issues.push({
            severity: 'error',
            code: 'DUPLICATE_JOIN_OUTPUT',
            message: `「${name}」存在重复汇聚输出字段：${mapping.name}`,
            nodeId: node.id,
          });
        }
        joinOutputNames.add(mapping.name);
        for (const token of findInvalidReferences(
          mapping.value,
          joinBranchAllowed,
        )) {
          issues.push({
            severity: 'error',
            code: 'INVALID_VARIABLE_REFERENCE',
            message: `「${name}」汇聚输出「${mapping.label || mapping.name}」引用了不可用变量 ${token}`,
            nodeId: node.id,
          });
        }
      }
      for (const issue of validateSchemaDefinition(config.outputSchema ?? [])) {
        issues.push({
          severity: 'error',
          code: 'INVALID_OUTPUT_SCHEMA',
          message: `「${name}」输出定义不合法：${issue.path.join('.') || '字段'} ${issue.message}`,
          nodeId: node.id,
        });
      }
    }

    if (config.kind === 'human') {
      if (!config.title.trim()) {
        issues.push({
          severity: 'error',
          code: 'MISSING_HUMAN_TITLE',
          message: `「${name}」尚未填写待办标题`,
          nodeId: node.id,
        });
      }
      const validRoles = config.assigneeRoles.filter((role) => role.trim().length > 0);
      const validUsers = (config.assigneeUsers ?? []).filter((user) => user.trim().length > 0);
      if (
        (validRoles.length === 0 && validUsers.length === 0) ||
        validRoles.length !== config.assigneeRoles.length ||
        validUsers.length !== (config.assigneeUsers ?? []).length
      ) {
        issues.push({
          severity: 'error',
          code: 'MISSING_HUMAN_ASSIGNEE',
          message: `「${name}」至少需要填写一个处理角色或指定处理人`,
          nodeId: node.id,
        });
      } else {
        // 平台角色与人员目录能力未开放期间，明确标记为未校验，不将非空字符串等同于真实权限校验通过
        const summary = [
          validRoles.length > 0 ? `角色：${validRoles.join('、')}` : '',
          validUsers.length > 0 ? `人员：${validUsers.join('、')}` : '',
        ]
          .filter(Boolean)
          .join('；');
        issues.push({
          severity: 'warning',
          code: 'UNVERIFIED_HUMAN_ROLES',
          message: `「${name}」的授权范围（${summary}）尚未经平台用户/角色目录校验，请确认与真实权限一致`,
          nodeId: node.id,
        });
      }
      const allowedTokens = (visibility[node.id] ?? []).map(
        (variable) => variable.token,
      );
      for (const token of findInvalidReferences(
        config.description ?? '',
        allowedTokens,
      )) {
        issues.push({
          severity: 'error',
          code: 'INVALID_VARIABLE_REFERENCE',
          message: `「${name}」处理说明引用了不可用变量 ${token}`,
          nodeId: node.id,
        });
      }
      for (const issue of validateSchemaDefinition(config.outputSchema ?? [])) {
        issues.push({
          severity: 'error',
          code: 'INVALID_OUTPUT_SCHEMA',
          message: `「${name}」反馈字段不合法：${issue.path.join('.') || '字段'} ${issue.message}`,
          nodeId: node.id,
        });
      }
    }

    if (config.kind === 'supervisor') {
      if (!config.goal.trim()) {
        issues.push({
          severity: 'error',
          code: 'MISSING_SUPERVISOR_GOAL',
          message: `「${name}」尚未填写协调目标`,
          nodeId: node.id,
        });
      }
      if (
        config.allowedAgents.length === 0 ||
        config.allowedAgents.some((agent) => !agent.trim())
      ) {
        issues.push({
          severity: 'error',
          code: 'MISSING_SUPERVISOR_AGENTS',
          message: `「${name}」尚未选择可调遣的智能体`,
          nodeId: node.id,
        });
      }
      const allowedTokens = (visibility[node.id] ?? []).map(
        (variable) => variable.token,
      );
      for (const token of findInvalidReferences(config.goal, allowedTokens)) {
        issues.push({
          severity: 'error',
          code: 'INVALID_VARIABLE_REFERENCE',
          message: `「${name}」协调目标引用了不可用变量 ${token}`,
          nodeId: node.id,
        });
      }
      for (const issue of validateSchemaDefinition(config.outputSchema ?? [])) {
        issues.push({
          severity: 'error',
          code: 'INVALID_OUTPUT_SCHEMA',
          message: `「${name}」输出结果定义不合法：${issue.path.join('.') || '字段'} ${issue.message}`,
          nodeId: node.id,
        });
      }
    }
  }

  // 使用真实编译器兜底，确保前端实时校验与后端发布结果 100% 一致
  if (!issues.some((issue) => issue.severity === 'error')) {
    try {
      compileWorkflowDraft({
        workflowId: input.workflowId,
        version: 1,
        canvas,
        business,
      });
    } catch (error) {
      if (error instanceof CompileValidationError) {
        issues.push({
          severity: 'error',
          code: error.code,
          message: error.message,
          ...(error.nodeId ? { nodeId: error.nodeId } : {}),
        });
      } else if (error instanceof UnsupportedCompileFeatureError) {
        issues.push({
          severity: 'error',
          code: error.code,
          message: error.message,
          ...(error.nodeId ? { nodeId: error.nodeId } : {}),
        });
      } else {
        throw error;
      }
    }
  }

  const sorted = [
    ...issues.filter((issue) => issue.severity === 'error'),
    ...issues.filter((issue) => issue.severity === 'warning'),
  ];
  return {
    valid: !sorted.some((issue) => issue.severity === 'error'),
    issues: sorted,
  };
}

function inferValueExprType(
  expr: ValueExpr,
  visibleByToken: Map<string, VisibleVariable>,
): string | null {
  if (expr.kind === 'literal') {
    if (expr.value === null) return 'null';
    if (Array.isArray(expr.value)) return 'array';
    return typeof expr.value;
  }
  const token = compileStructuredRef(expr);
  const found = visibleByToken.get(token);
  if (!found || found.type === 'any') return null;
  if (found.type === 'datetime' || found.type === 'file') return 'string';
  return found.type;
}

function checkConditionRuleTypeCompatibility(
  rule: ConditionRule,
  visible: VisibleVariable[],
): string[] {
  const byToken = new Map(visible.map((v) => [v.token, v]));
  const messages: string[] = [];

  for (const operand of rule.conditions) {
    const leftType = inferValueExprType(operand.left, byToken);
    const rightType = operand.right
      ? inferValueExprType(operand.right, byToken)
      : null;

    if (
      operand.operator === 'gt' ||
      operand.operator === 'gte' ||
      operand.operator === 'lt' ||
      operand.operator === 'lte'
    ) {
      if (leftType && leftType !== 'number' && leftType !== 'string') {
        messages.push(`数值/大小比较左侧类型为 ${leftType}，请改用数值或日期字段`);
      }
      if (rightType && rightType !== 'number' && rightType !== 'string') {
        messages.push(`数值/大小比较右侧类型为 ${rightType}，请填写数值`);
      }
      if (leftType === 'number' && rightType === 'string') {
        messages.push('数值字段不能与文本做大小比较，请填写数字');
      }
    } else if (
      operand.operator === 'contains' ||
      operand.operator === 'notContains'
    ) {
      if (leftType && leftType !== 'string' && leftType !== 'array') {
        messages.push(`包含判断仅支持文本或列表，当前左侧类型为 ${leftType}`);
      }
    } else if (operand.operator === 'in' || operand.operator === 'notIn') {
      if (rightType && rightType !== 'array') {
        messages.push(`集合包含判断右侧应为列表，当前类型为 ${rightType}`);
      }
    } else if (operand.operator === 'eq' || operand.operator === 'neq') {
      if (
        leftType &&
        rightType &&
        leftType !== 'null' &&
        rightType !== 'null' &&
        leftType !== rightType
      ) {
        messages.push(`等值比较左右类型不一致（${leftType} 与 ${rightType}），可能导致判断恒为假`);
      }
    }
  }

  return messages;
}
