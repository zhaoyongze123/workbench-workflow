import {
  CompileValidationError,
  UnsupportedCompileFeatureError,
  businessConfigSchema,
  compileWorkflowDraft,
  computeVariableVisibility,
  editorCanvasDocumentSchema,
  findInvalidReferences,
  validateSchemaDefinition,
  type EditorCanvasDocument,
  type WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts';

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
 * 草稿发布前校验：在真正编译/发布前收集所有可定位问题。
 * 阻断项（error）与风险提示（warning）分开，保证前端问题面板可点击定位节点；
 * 最终仍调用一次真实编译器兜底，确保校验结果与发布行为一致。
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
      issues.push({
        severity: 'error',
        code: 'INVALID_BUSINESS_CONFIG',
        message: `${issue.path.join('.')}: ${issue.message}`,
      });
    }
    return { valid: false, issues };
  }

  const canvas = canvasResult.data;
  const business = businessResult.data;

  // 画布与业务配置对齐
  const nodeById = new Map(canvas.nodes.map((node) => [node.id, node]));
  for (const node of canvas.nodes) {
    const config = business.nodes[node.id];
    if (!config) {
      issues.push({
        severity: 'error',
        code: 'MISSING_NODE_CONFIG',
        message: `节点 ${node.label}（${node.id}）缺少业务配置`,
        nodeId: node.id,
      });
      continue;
    }
    if (config.kind !== node.kind) {
      issues.push({
        severity: 'error',
        code: 'NODE_KIND_MISMATCH',
        message: `节点 ${node.id} 类型不一致：画布为 ${node.kind}，业务配置为 ${config.kind}`,
        nodeId: node.id,
      });
    }
  }
  for (const nodeId of Object.keys(business.nodes)) {
    if (!nodeById.has(nodeId)) {
      issues.push({
        severity: 'error',
        code: 'ORPHAN_BUSINESS_CONFIG',
        message: `业务配置引用了不存在的节点: ${nodeId}`,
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
      message: '工作流必须包含一个 Start 节点',
    });
  } else if (startNodes.length > 1) {
    for (const node of startNodes.slice(1)) {
      issues.push({
        severity: 'error',
        code: 'MULTIPLE_START',
        message: `工作流只能包含一个 Start 节点，发现多余节点 ${node.id}`,
        nodeId: node.id,
      });
    }
  }
  if (endNodes.length === 0) {
    issues.push({
      severity: 'error',
      code: 'MISSING_END',
      message: '工作流必须包含一个 End 节点',
    });
  } else if (endNodes.length > 1) {
    for (const node of endNodes.slice(1)) {
      issues.push({
        severity: 'error',
        code: 'MULTIPLE_END',
        message: `工作流只能包含一个 End 节点，发现多余节点 ${node.id}`,
        nodeId: node.id,
      });
    }
  }

  // 连线基础合法性
  const outgoing = new Map<string, string[]>();
  for (const node of canvas.nodes) outgoing.set(node.id, []);
  for (const edge of canvas.edges) {
    if (!nodeById.has(edge.source) || !nodeById.has(edge.target)) {
      issues.push({
        severity: 'error',
        code: 'INVALID_EDGE',
        message: `连线 ${edge.id} 引用了不存在的节点`,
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
        message: `连线 ${edge.id} 不能连接节点自身`,
        edgeId: edge.id,
        nodeId: edge.source,
      });
      continue;
    }
    outgoing.get(edge.source)?.push(edge.target);
  }

  let visibility: ReturnType<typeof computeVariableVisibility> = {};
  try {
    visibility = computeVariableVisibility(canvas, business);
  } catch {
    // 数据配置不完整时可见性分析可能失败，由后续具体问题呈现
  }

  // 逐节点配置校验
  for (const node of canvas.nodes) {
    const config = business.nodes[node.id];
    if (!node.label.trim()) {
      issues.push({
        severity: 'warning',
        code: 'EMPTY_NODE_LABEL',
        message: `节点 ${node.id} 未设置展示名称`,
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
          message: `Start 输入定义不合法：${issue.path.join('.')}: ${issue.message}`,
          nodeId: node.id,
        });
      }
      if (config.inputSchema.length === 0) {
        issues.push({
          severity: 'warning',
          code: 'EMPTY_INPUT_SCHEMA',
          message: 'Start 未声明输入字段，运行时只能传入空输入',
          nodeId: node.id,
        });
      }
    }

    if (config.kind === 'agent') {
      if (!config.agentCode.trim()) {
        issues.push({
          severity: 'error',
          code: 'MISSING_AGENT_CODE',
          message: `Agent 节点 ${node.id} 缺少 Agent 引用 (agentCode)`,
          nodeId: node.id,
        });
      }
      if (!config.instruction.trim()) {
        issues.push({
          severity: 'error',
          code: 'MISSING_INSTRUCTION',
          message: `Agent 节点 ${node.id} 缺少任务指令`,
          nodeId: node.id,
        });
      }
      const schemaIssues = validateSchemaDefinition(config.outputSchema ?? []);
      for (const issue of schemaIssues) {
        issues.push({
          severity: 'error',
          code: 'INVALID_OUTPUT_SCHEMA',
          message: `Agent 节点 ${node.id} 输出约定不合法：${issue.path.join('.')}: ${issue.message}`,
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
          message: `Agent 节点 ${node.id} 引用了不可见变量: ${token}`,
          nodeId: node.id,
        });
      }
      if ((config.outputSchema ?? []).length === 0) {
        issues.push({
          severity: 'warning',
          code: 'EMPTY_AGENT_OUTPUT_SCHEMA',
          message: `Agent 节点 ${node.id} 未声明输出约定，下游节点无法引用其输出`,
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
            message: `End 输出字段名重复: ${mapping.name}`,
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
            message: `End 输出 ${mapping.name} 引用了不可见变量: ${token}`,
            nodeId: node.id,
          });
        }
      }
      if (config.outputs.length === 0) {
        issues.push({
          severity: 'warning',
          code: 'EMPTY_END_OUTPUTS',
          message: 'End 未配置输出字段，运行结果仅包含引擎默认输出',
          nodeId: node.id,
        });
      }
    }

    if (config.kind === 'condition') {
      const allowedTokens = (visibility[node.id] ?? []).map(
        (variable) => variable.token,
      );
      const branchIds = new Set<string>();
      for (const branch of config.branches) {
        if (branchIds.has(branch.id)) {
          issues.push({
            severity: 'error',
            code: 'DUPLICATE_BRANCH_ID',
            message: `条件分支 id 重复: ${branch.id}`,
            nodeId: node.id,
          });
        }
        branchIds.add(branch.id);
        const invalidReferences = findInvalidReferences(
          branch.rule,
          allowedTokens,
        );
        for (const token of invalidReferences) {
          issues.push({
            severity: 'error',
            code: 'INVALID_VARIABLE_REFERENCE',
            message: `条件分支「${branch.label}」引用了不可见变量: ${token}`,
            nodeId: node.id,
          });
        }
      }
      if (config.defaultBranchId && !branchIds.has(config.defaultBranchId)) {
        issues.push({
          severity: 'error',
          code: 'INVALID_DEFAULT_BRANCH',
          message: `默认分支 ${config.defaultBranchId} 不存在`,
          nodeId: node.id,
        });
      }
    }

    if (config.kind === 'loop') {
      if (config.mode === 'collection' && !config.collection?.trim()) {
        issues.push({
          severity: 'error',
          code: 'MISSING_LOOP_COLLECTION',
          message: '集合遍历模式缺少集合输入',
          nodeId: node.id,
        });
      }
      if (config.mode === 'condition' && !config.condition?.trim()) {
        issues.push({
          severity: 'error',
          code: 'MISSING_LOOP_CONDITION',
          message: '条件循环模式缺少循环继续条件',
          nodeId: node.id,
        });
      }
      if (config.mode === 'collection' && config.collection) {
        const allowedTokens = (visibility[node.id] ?? []).map(
          (variable) => variable.token,
        );
        for (const token of findInvalidReferences(
          config.collection,
          allowedTokens,
        )) {
          issues.push({
            severity: 'error',
            code: 'INVALID_VARIABLE_REFERENCE',
            message: `循环集合输入引用了不可见变量: ${token}`,
            nodeId: node.id,
          });
        }
      }
      for (const issue of validateSchemaDefinition(config.outputSchema ?? [])) {
        issues.push({
          severity: 'error',
          code: 'INVALID_OUTPUT_SCHEMA',
          message: `Loop 输出约定不合法：${issue.path.join('.')}: ${issue.message}`,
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
            'Join waitFor=any 暂不支持：Conductor 原生 JOIN 仅支持等待全部分支完成',
          nodeId: node.id,
        });
      }
      for (const issue of validateSchemaDefinition(config.outputSchema ?? [])) {
        issues.push({
          severity: 'error',
          code: 'INVALID_OUTPUT_SCHEMA',
          message: `Join 输出约定不合法：${issue.path.join('.')}: ${issue.message}`,
          nodeId: node.id,
        });
      }
    }

    if (config.kind === 'human') {
      if (!config.title.trim()) {
        issues.push({
          severity: 'error',
          code: 'MISSING_HUMAN_TITLE',
          message: '人工任务缺少标题',
          nodeId: node.id,
        });
      }
      if (
        config.assigneeRoles.length === 0 ||
        config.assigneeRoles.some((role) => !role.trim())
      ) {
        issues.push({
          severity: 'error',
          code: 'MISSING_HUMAN_ASSIGNEE',
          message: '人工任务缺少处理角色',
          nodeId: node.id,
        });
      }
      for (const issue of validateSchemaDefinition(config.outputSchema ?? [])) {
        issues.push({
          severity: 'error',
          code: 'INVALID_OUTPUT_SCHEMA',
          message: `Human 输出约定不合法：${issue.path.join('.')}: ${issue.message}`,
          nodeId: node.id,
        });
      }
    }

    if (config.kind === 'supervisor') {
      if (!config.goal.trim()) {
        issues.push({
          severity: 'error',
          code: 'MISSING_SUPERVISOR_GOAL',
          message: 'Supervisor 缺少编排目标',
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
          message: 'Supervisor 缺少允许调用的 Agent',
          nodeId: node.id,
        });
      }
      for (const issue of validateSchemaDefinition(config.outputSchema ?? [])) {
        issues.push({
          severity: 'error',
          code: 'INVALID_OUTPUT_SCHEMA',
          message: `Supervisor 输出约定不合法：${issue.path.join('.')}: ${issue.message}`,
          nodeId: node.id,
        });
      }
    }
  }

  // 使用真实编译器兜底，确保校验通过即可发布（除非发布阶段外部依赖失败）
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
