import {
  computeVariableVisibility,
  validateWorkflowDraft,
  type EditorCanvasDocument,
  type WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts';

export interface AxDiagnosticItem {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  nodeId?: string;
  fixHint?: string;
  /** 当涉及变量引用错误时，自动附带该节点真正可见的变量表达式白名单 */
  visibleVariables?: string[];
}

export interface AxNextStep {
  action: string;
  reason: string;
  when?: string;
  suggestedInput?: Record<string, unknown>;
}

export type AxAgentVerificationStatus = 'verified' | 'unverified' | 'has_missing';

export interface AxDiagnosticsSummary {
  canPublish: boolean;
  agentVerification: AxAgentVerificationStatus;
  errorCount: number;
  warningCount: number;
  errors: AxDiagnosticItem[];
  warnings: AxDiagnosticItem[];
  topology: string[];
  exposedVariables: Record<string, string[]>;
}

export interface AxResponse<T> {
  ok: boolean;
  summary: string;
  data: T;
  diagnostics?: AxDiagnosticsSummary;
  nextSteps?: AxNextStep[];
}

function buildFixHint(code: string, nodeId?: string): string | undefined {
  switch (code) {
    case 'MISSING_AGENT_CODE':
      return `为节点 ${nodeId ?? ''} 指定有效的 agentCode（可通过 workflow.context.inspect 查看可用 Agent 列表）。`;
    case 'MISSING_INSTRUCTION':
      return `为节点 ${nodeId ?? ''} 补充自然语言任务指令，可用 \${节点ID.output.字段} 引用上游变量。`;
    case 'INVALID_VARIABLE_REFERENCE':
    case 'INVALID_REFERENCE':
      return `请检查节点 ${nodeId ?? ''} 中的 \${...} 变量引用，仅使用下方 visibleVariables 列出的可见变量。`;
    case 'MISSING_START':
    case 'MISSING_END':
      return '请使用 workflow.blueprint.save 或补充 start / end 节点。';
    case 'UNREACHABLE_NODE':
      return `节点 ${nodeId ?? ''} 未从 start 连线可达，请检查 edges 或使用 patch.connect 连通。`;
    case 'DEAD_END_NODE':
      return `节点 ${nodeId ?? ''} 无法到达 end 节点，请将其连接到下游节点或 end。`;
    case 'LOOP_MISSING_BODY':
      return `Loop 节点 ${nodeId ?? ''} 需要至少一个子节点（可在 blueprint 中通过 body.nodes 声明）。`;
    case 'CONDITION_MISSING_BRANCH_EDGE':
      return `条件节点 ${nodeId ?? ''} 存在未连线的分支，请补充对应 handle=分支id 的连线。`;
    case 'PARALLEL_NEEDS_JOIN':
      return '并行节点建议搭配 join 汇聚节点合流。';
    default:
      return undefined;
  }
}

/**
 * 构建面向 Agent 的自愈诊断报告：
 * - 统一调用权威 validateWorkflowDraft；
 * - 对齐 INVALID_VARIABLE_REFERENCE，自动附带 visibleVariables 白名单与 fixHint；
 * - 明确区分 agentVerification（verified / unverified / has_missing）。
 */
export function buildAxDiagnostics(params: {
  workflowId: string;
  canvas: EditorCanvasDocument;
  business: WorkbenchBusinessConfig;
  availableAgentCodes?: string[] | null;
}): AxDiagnosticsSummary {
  const validation = validateWorkflowDraft({
    workflowId: params.workflowId,
    canvas: params.canvas,
    business: params.business,
  });

  const errors: AxDiagnosticItem[] = [];
  const warnings: AxDiagnosticItem[] = [];
  const visibilityMap = computeVariableVisibility(params.canvas, params.business);

  for (const issue of validation.issues) {
    const isRefIssue =
      issue.code === 'INVALID_VARIABLE_REFERENCE' ||
      issue.code.includes('REFERENCE') ||
      issue.code === 'COMPILE_ERROR' ||
      issue.message.includes('不可见变量');

    let visibleVariables: string[] | undefined;
    if (isRefIssue && issue.nodeId) {
      visibleVariables = (visibilityMap[issue.nodeId] ?? [])
        .map((v) => v.token)
        .slice(0, 30);
    }

    const fixHint =
      buildFixHint(issue.code, issue.nodeId) ??
      (isRefIssue && issue.nodeId
        ? `请检查节点 ${issue.nodeId} 中的 \${...} 变量引用，仅使用下方 visibleVariables 列出的可见变量。`
        : undefined);

    const item: AxDiagnosticItem = {
      severity: issue.severity,
      code: issue.code,
      message: issue.message,
      ...(issue.nodeId ? { nodeId: issue.nodeId } : {}),
      ...(fixHint ? { fixHint } : {}),
      ...(visibleVariables ? { visibleVariables } : {}),
    };

    if (issue.severity === 'error') {
      errors.push(item);
    } else {
      warnings.push(item);
    }
  }

  const referencedAgents = new Set<string>();
  for (const cfg of Object.values(params.business.nodes)) {
    if (cfg.kind === 'agent' && cfg.agentCode.trim()) {
      referencedAgents.add(cfg.agentCode.trim());
    } else if (cfg.kind === 'supervisor') {
      for (const a of cfg.allowedAgents) {
        if (a.trim()) referencedAgents.add(a.trim());
      }
    }
  }

  let agentVerification: AxAgentVerificationStatus = 'verified';
  if (referencedAgents.size > 0) {
    if (!params.availableAgentCodes || params.availableAgentCodes.length === 0) {
      agentVerification = 'unverified';
      warnings.push({
        severity: 'warning',
        code: 'AGENT_CATALOG_UNVERIFIED',
        message:
          params.availableAgentCodes === null
            ? '当前未能连接 Agent 目录服务，无法核验所选 agentCode 是否真实可用。'
            : '当前用户可用 Agent 目录为空，无法核验所选 agentCode 是否已安装。',
        fixHint:
          '工作流结构已校验，但运行前请确保对应 Agent 已在 Workbench Explore 安装并可用。',
      });
    } else {
      const known = new Set(params.availableAgentCodes);
      for (const [nodeId, cfg] of Object.entries(params.business.nodes)) {
        if (
          cfg.kind === 'agent' &&
          cfg.agentCode.trim() &&
          !known.has(cfg.agentCode.trim())
        ) {
          agentVerification = 'has_missing';
          warnings.push({
            severity: 'warning',
            code: 'AGENT_NOT_IN_CATALOG',
            nodeId,
            message: `节点 ${nodeId} 引用的 Agent「${cfg.agentCode}」不在当前用户可用目录中`,
            fixHint: `请确认是否已在 Explore 安装该 Agent，或改用可用 Agent：${params.availableAgentCodes.slice(0, 8).join(', ')}`,
          });
        }
        if (cfg.kind === 'supervisor') {
          const missing = cfg.allowedAgents.filter((a) => !known.has(a));
          if (missing.length > 0) {
            agentVerification = 'has_missing';
            warnings.push({
              severity: 'warning',
              code: 'AGENT_NOT_IN_CATALOG',
              nodeId,
              message: `Supervisor 节点 ${nodeId} 包含未在目录中的 Agent：${missing.join(', ')}`,
              fixHint: `请替换为当前用户可用 Agent：${params.availableAgentCodes.slice(0, 8).join(', ')}`,
            });
          }
        }
      }
    }
  }

  const exposedVariables: Record<string, string[]> = {};
  for (const [nodeId, cfg] of Object.entries(params.business.nodes)) {
    if (cfg.kind === 'start') {
      if (cfg.inputSchema.length > 0) {
        exposedVariables.workflowInput = cfg.inputSchema.map(
          (f) => `\${workflow.input.${f.name}}`,
        );
      }
      continue;
    }
    if ('outputSchema' in cfg && Array.isArray(cfg.outputSchema) && cfg.outputSchema.length > 0) {
      exposedVariables[nodeId] = cfg.outputSchema.map(
        (f) => `\${${nodeId}.output.${f.name}}`,
      );
    } else if (
      (cfg.kind === 'loop' || cfg.kind === 'join') &&
      Array.isArray(cfg.outputMappings) &&
      cfg.outputMappings.length > 0
    ) {
      exposedVariables[nodeId] = cfg.outputMappings.map(
        (m) => `\${${nodeId}.output.${m.name}}`,
      );
    }
  }

  const topology = params.canvas.edges.map((e) =>
    e.sourceHandle ? `${e.source} -[${e.sourceHandle}]-> ${e.target}` : `${e.source} -> ${e.target}`,
  );

  return {
    canPublish: errors.length === 0,
    agentVerification,
    errorCount: errors.length,
    warningCount: warnings.length,
    errors,
    warnings,
    topology,
    exposedVariables,
  };
}

/**
 * 按真实运行失败原因生成精准的自愈建议，避免一刀切建议修改蓝图。
 */
export function classifyRunFailureNextSteps(params: {
  workflowId: string;
  status: string;
  reasonForIncompletion?: string | null;
  pendingInterventionQuestion?: string | null;
  tasks: Array<{ status?: string | null; error?: string | null }>;
}): AxNextStep[] {
  if (params.status === 'WAITING_HUMAN' && params.pendingInterventionQuestion) {
    return [
      {
        action: 'user.manual_action',
        reason: `流程正在等待人工确认：「${params.pendingInterventionQuestion}」，请提醒用户在站内信或执行详情中完成选择或回复（确认后将沿用原会话继续执行）。`,
      },
    ];
  }

  if (!['FAILED', 'TIMED_OUT'].includes(params.status)) {
    return [];
  }

  const allErrors = [
    params.reasonForIncompletion ?? '',
    ...params.tasks.map((t) => t.error ?? ''),
  ]
    .join('\n')
    .trim();
  const lower = allErrors.toLowerCase();

  if (
    lower.includes('auth_expired') ||
    lower.includes('invalid_grant') ||
    lower.includes('consent_required') ||
    lower.includes('requires_authorization') ||
    lower.includes('后台执行授权')
  ) {
    return [
      {
        action: 'user.manual_action',
        reason:
          '失败原因为平台授权或后台离线委托未就绪，请引导用户在工作流编辑页重新「申请后台授权」或完成对应应用授权后再从断点继续。',
      },
    ];
  }

  if (
    lower.includes('agent_not_installed') ||
    lower.includes('agent or version not found') ||
    lower.includes('resource_not_found')
  ) {
    return [
      {
        action: 'workflow.context.inspect',
        reason:
          '目标 Agent 未安装或不可用，请引导用户在 Workbench Explore 安装该 Agent，或通过 workflow.context.inspect 更换可用 agentCode。',
      },
    ];
  }

  if (
    lower.includes('execution_blocked') ||
    lower.includes('外部依赖或授权受阻')
  ) {
    return [
      {
        action: 'user.manual_action',
        reason:
          '任务在外部依赖处触发了硬阻塞，请先根据错误信息解除外部阻塞后，提醒用户在执行中心或站内信点击「从断点继续」。',
      },
    ];
  }

  if (
    lower.includes('timeout') ||
    lower.includes('timed_out') ||
    lower.includes('rate_limited') ||
    lower.includes('upstream_error') ||
    lower.includes('502') ||
    lower.includes('503')
  ) {
    return [
      {
        action: 'workflow.run.execute',
        reason: '疑似外部服务暂时超时或限流，可稍后重新试跑验证。',
        suggestedInput: { workflowId: params.workflowId, mode: 'test', input: {} },
      },
    ];
  }

  if (
    lower.includes('输出不满足输出约定') ||
    lower.includes('不可见变量') ||
    lower.includes('invalid_variable_reference')
  ) {
    return [
      {
        action: 'workflow.blueprint.patch',
        reason:
          '节点输出或变量引用与契约不匹配，请调用 workflow.get(view="nodes") 检查可见变量并修正 instruction / outputSchema 后重新试跑。',
        suggestedInput: { workflowId: params.workflowId },
      },
    ];
  }

  return [
    {
      action: 'workflow.get',
      reason:
        '请结合失败步骤的 error 详情排查节点配置或输入数据，必要时用 workflow.blueprint.patch 调整后重新试跑。',
      suggestedInput: { workflowId: params.workflowId, view: 'blueprint' },
    },
  ];
}
