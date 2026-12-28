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

export interface AxDiagnosticsSummary {
  canPublish: boolean;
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
 * - 变量引用出错时自动附带该节点可见变量白名单；
 * - 核对 Agent 目录可用性并汇总当前各节点暴露变量与拓扑。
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
      issue.code.includes('REFERENCE') ||
      issue.code === 'COMPILE_ERROR' ||
      issue.message.includes('不可见变量');

    let visibleVariables: string[] | undefined;
    if (isRefIssue && issue.nodeId) {
      visibleVariables = (visibilityMap[issue.nodeId] ?? [])
        .map((v) => v.token)
        .slice(0, 30);
    }

    const item: AxDiagnosticItem = {
      severity: issue.severity,
      code: issue.code,
      message: issue.message,
      ...(issue.nodeId ? { nodeId: issue.nodeId } : {}),
      ...(buildFixHint(issue.code, issue.nodeId)
        ? { fixHint: buildFixHint(issue.code, issue.nodeId) }
        : {}),
      ...(visibleVariables ? { visibleVariables } : {}),
    };

    if (issue.severity === 'error') {
      errors.push(item);
    } else {
      warnings.push(item);
    }
  }

  if (params.availableAgentCodes && params.availableAgentCodes.length > 0) {
    const known = new Set(params.availableAgentCodes);
    for (const [nodeId, cfg] of Object.entries(params.business.nodes)) {
      if (cfg.kind === 'agent' && cfg.agentCode.trim() && !known.has(cfg.agentCode.trim())) {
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
    errorCount: errors.length,
    warningCount: warnings.length,
    errors,
    warnings,
    topology,
    exposedVariables,
  };
}
