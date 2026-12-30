import { Inject, Injectable, Optional } from '@nestjs/common';
import type { GatewayUserContext } from '@basilos-ai/workbench-sdk';
import {
  canvasAndBusinessToBlueprint,
  computeVariableVisibility,
  getNodeTestScope,
  sanitizeTriggerConfigForTransfer,
  summarizePublishChanges,
} from '@workbench-workflow/contracts';
import { z } from 'zod';
import { ExecutionProjectionService } from '../executions/execution-projection.service.js';
import { ExecutionSessionService } from '../executions/execution-session.service.js';
import {
  WORKBENCH_PORT,
  type WorkbenchPort,
  type WorkbenchUserIdentity,
} from '../integrations/workbench/workbench.port.js';
import { previewSchedule } from '../triggers/cron-schedule.js';
import { TriggersService } from '../triggers/triggers.service.js';
import {
  assertTriggerCompatible,
  scheduleConfigSchema,
} from '../workflows/trigger-compatibility.js';
import { WorkflowDelegationsService } from '../workflows/workflow-delegations.service.js';
import { WorkflowsService } from '../workflows/workflows.service.js';
import {
  buildAxDiagnostics,
  classifyRunFailureNextSteps,
  type AxDiagnosticsSummary,
  type AxNextStep,
  type AxResponse,
} from './ax-envelope.js';
import { AX_TEMPLATE_INDEX, getAxGuide } from './ax-guides.js';

export const inspectContextInputSchema = z
  .object({
    keyword: z.string().trim().max(200).optional(),
    agentKeyword: z.string().trim().max(200).optional(),
    limit: z.number().int().min(1).max(50).default(20),
  })
  .strict();

export const getWorkflowInputSchema = z
  .object({
    workflowId: z.string().uuid(),
    view: z
      .enum(['summary', 'blueprint', 'nodes', 'readiness', 'diff', 'test_scope'])
      .default('blueprint'),
    nodeIds: z.array(z.string().min(1)).optional(),
    testNodeId: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.view === 'test_scope' && !val.testNodeId) {
      ctx.addIssue({
        code: 'custom',
        path: ['testNodeId'],
        message: 'view="test_scope" 时必须传入 testNodeId',
      });
    }
  });

export const listRunsInputSchema = z
  .object({
    workflowId: z.string().uuid().optional(),
    keyword: z.string().trim().max(200).optional(),
    status: z.string().trim().max(32).optional(),
    kind: z.enum(['production', 'test']).optional(),
    source: z
      .enum(['manual', 'trigger', 'webhook', 'schedule', 'event', 'rerun', 'capability'])
      .optional(),
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
    includeTriggerRecords: z.boolean().optional(),
    limit: z.number().int().min(1).max(50).default(10),
    offset: z.number().int().min(0).default(0),
  })
  .strict();

export const inspectRunInputSchema = z
  .object({
    runId: z.string().uuid(),
    view: z
      .enum(['summary', 'failures', 'nodes', 'artifacts', 'full'])
      .default('summary'),
    nodeIds: z.array(z.string().min(1)).optional(),
  })
  .strict();

/**
 * AX 只读查询与诊断投影服务：
 * - 上下文与编排规范按需披露；
 * - 正式版运行就绪检查（严格隔离草稿错误、正式版校验与 Agent 可用性）；
 * - 差异摘要、单步试跑范围预览、历史运行与未触发记录诊断、运行产物查询。
 */
@Injectable()
export class AxQueryService {
  constructor(
    private readonly workflows: WorkflowsService,
    private readonly triggers: TriggersService,
    private readonly projection: ExecutionProjectionService,
    @Inject(WORKBENCH_PORT) private readonly workbench: WorkbenchPort,
    @Optional() private readonly delegations?: WorkflowDelegationsService,
    @Optional() private readonly sessionService?: ExecutionSessionService,
  ) {}

  async inspectContext(
    input: z.infer<typeof inspectContextInputSchema>,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
  ): Promise<
    AxResponse<{
      workflows: Array<{
        id: string;
        name: string;
        enabled: boolean;
        publishedVersionLabel: string | null;
        hasUnpublishedChanges: boolean;
        draftRevision: number;
        updatedAt: string;
        lastRunId: string | null;
        lastRunStatus: string | null;
        lastRunAt: string | null;
        editorUrl: string;
      }>;
      workflowTotal: number;
      hasMoreWorkflows: boolean;
      agents: Array<{ agentCode: string; name: string; description: string }>;
      agentTotal: number;
      hasMoreAgents: boolean;
      agentCatalogAvailable: boolean;
      templates: typeof AX_TEMPLATE_INDEX;
    }>
  > {
    const keyword = input.keyword?.toLowerCase() ?? '';
    const agentKeyword = input.agentKeyword?.toLowerCase() ?? '';
    const limit = input.limit;

    const allWorkflows = await this.workflows.list(currentUser);
    const matchedWorkflows = keyword
      ? allWorkflows.filter((wf) => wf.name.toLowerCase().includes(keyword))
      : allWorkflows;
    const workflowTotal = matchedWorkflows.length;
    const slicedWorkflows = matchedWorkflows.slice(0, limit).map((wf) => ({
      id: wf.id,
      name: wf.name,
      enabled: wf.enabled,
      publishedVersionLabel: wf.publishedVersionLabel,
      hasUnpublishedChanges: wf.hasUnpublishedChanges,
      draftRevision: wf.draftRevision,
      updatedAt: wf.updatedAt.toISOString(),
      lastRunId: wf.lastProductionRun?.runId ?? null,
      lastRunStatus: wf.lastProductionRun?.status ?? null,
      lastRunAt: wf.lastProductionRun?.createdAt?.toISOString() ?? null,
      editorUrl: `/workflows/${wf.id}`,
    }));

    let allAgents: Array<{ agentCode: string; name: string; description: string }> = [];
    let agentCatalogAvailable = true;
    try {
      const list = await this.workbench.listAgents({ userContext });
      allAgents = list.map((a) => ({
        agentCode: a.id,
        name: a.name,
        description: a.description ?? '',
      }));
    } catch {
      agentCatalogAvailable = false;
    }

    const matchedAgents = agentKeyword
      ? allAgents.filter(
          (a) =>
            a.agentCode.toLowerCase().includes(agentKeyword) ||
            a.name.toLowerCase().includes(agentKeyword) ||
            a.description.toLowerCase().includes(agentKeyword),
        )
      : allAgents;
    const agentTotal = matchedAgents.length;
    const slicedAgents = matchedAgents.slice(0, limit);

    return {
      ok: true,
      summary: `匹配到 ${workflowTotal} 条工作流（本次返回 ${slicedWorkflows.length} 条）、${
        agentCatalogAvailable
          ? `${agentTotal} 个可用 Agent（本次返回 ${slicedAgents.length} 个）`
          : 'Agent 目录暂不可用'
      }、${AX_TEMPLATE_INDEX.length} 个内置模板。`,
      data: {
        workflows: slicedWorkflows,
        workflowTotal,
        hasMoreWorkflows: workflowTotal > limit,
        agents: slicedAgents,
        agentTotal,
        hasMoreAgents: agentTotal > limit,
        agentCatalogAvailable,
        templates: AX_TEMPLATE_INDEX,
      },
      nextSteps: [
        {
          action: 'workflow.blueprint.save',
          reason: '直接提交声明式 Blueprint 创建或更新工作流草稿（自动排版与校验）',
        },
        {
          action: 'workflow.run.list',
          reason: '当用户询问历史运行、昨天执行情况或某笔业务记录时检索 Run 列表与触发记录',
        },
        {
          action: 'workflow.guide.get',
          reason: '如需循环、条件分支、并行、触发器或 patch 示例，按需拉取对应主题规范',
          suggestedInput: { topic: 'templates' },
        },
      ],
    };
  }

  getGuide(body: { topic?: string } | undefined): AxResponse<ReturnType<typeof getAxGuide>> {
    const guide = getAxGuide(body?.topic);
    return {
      ok: true,
      summary: `已加载主题「${guide.topic}」：${guide.title}`,
      data: guide,
    };
  }

  async getWorkflow(
    input: z.infer<typeof getWorkflowInputSchema>,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
  ): Promise<AxResponse<Record<string, unknown>>> {
    const detail = await this.workflows.get(input.workflowId, currentUser);
    const triggers = await this.triggers.listForWorkflow(
      input.workflowId,
      currentUser,
    );

    const sanitizedTriggers = triggers.map((t) => ({
      name: t.name,
      type: t.type,
      enabled: t.enabled,
      hasSecret: Boolean(
        t.config &&
          typeof t.config === 'object' &&
          'secret' in t.config &&
          t.config.secret,
      ),
      config: sanitizeTriggerConfigForTransfer(t.config),
    }));

    const availableAgentCodes = await this.tryLoadAgentCodes(userContext);
    const diagnostics = buildAxDiagnostics({
      workflowId: detail.id,
      canvas: detail.canvas,
      business: detail.business,
      availableAgentCodes,
    });

    if (input.view === 'summary') {
      return {
        ok: true,
        summary: `工作流「${detail.name}」（v${detail.publishedVersionLabel ?? '未发布'}，草稿修订 #${detail.draftRevision}，共 ${detail.canvas.nodes.length} 个节点）。`,
        data: {
          workflowId: detail.id,
          name: detail.name,
          editorUrl: `/workflows/${detail.id}`,
          draftRevision: detail.draftRevision,
          publishedVersionLabel: detail.publishedVersionLabel,
          hasUnpublishedChanges: detail.hasUnpublishedChanges,
          enabled: detail.enabled,
          nodes: detail.canvas.nodes.map((n) => ({
            id: n.id,
            kind: n.kind,
            label: n.label,
            ...(n.parentId ? { parentId: n.parentId } : {}),
          })),
          triggers: sanitizedTriggers.map((t) => ({
            name: t.name,
            type: t.type,
            enabled: t.enabled,
            hasSecret: t.hasSecret,
          })),
        },
        diagnostics,
      };
    }

    if (input.view === 'diff') {
      const row = await this.workflows.requireRow(detail.id, currentUser);
      const publishedSnap = row.publishedSnapshot
        ? {
            canvas: row.publishedSnapshot.canvas,
            business: row.publishedSnapshot.business,
          }
        : null;
      const rawChanges = summarizePublishChanges(
        { canvas: detail.canvas, business: detail.business },
        publishedSnap,
      );
      const changes =
        publishedSnap &&
        rawChanges.length === 1 &&
        rawChanges[0] === '与当前正式版本无变化'
          ? []
          : rawChanges;
      const changeCount = changes.length;
      const hasChanges = changeCount > 0;

      const summary = detail.publishedVersionLabel
        ? hasChanges
          ? `草稿（修订 #${detail.draftRevision}）相对线上 v${detail.publishedVersionLabel} 共 ${changeCount} 项差异。`
          : `草稿（修订 #${detail.draftRevision}）与线上 v${detail.publishedVersionLabel} 无结构或配置差异。`
        : '该工作流尚未发布过正式版本，当前全部内容为首次草稿。';

      return {
        ok: true,
        summary,
        data: {
          workflowId: detail.id,
          name: detail.name,
          draftRevision: detail.draftRevision,
          publishedVersionLabel: detail.publishedVersionLabel,
          hasUnpublishedChanges: detail.hasUnpublishedChanges,
          hasChanges,
          changeCount,
          changesFromPublished: changes,
          liveTriggers: sanitizedTriggers.map((t) => ({
            name: t.name,
            type: t.type,
            enabled: t.enabled,
            hasSecret: t.hasSecret,
            config: t.config,
          })),
          triggersNote:
            '触发器属于线上实时配置，独立于草稿版本；修改已启用触发器会立即影响线上调度。',
          editorUrl: `/workflows/${detail.id}`,
        },
        diagnostics,
      };
    }

    if (input.view === 'test_scope') {
      const scope = getNodeTestScope(detail.canvas, input.testNodeId!);
      if ('code' in scope && scope.code) {
        const nextSteps: AxNextStep[] =
          scope.code === 'TEST_NODE_NOT_FOUND'
            ? [
                {
                  action: 'workflow.get',
                  reason:
                    '节点 ID 不存在，请先查看节点列表重新定位目标节点，不要自动扩大为整条流程试跑',
                  suggestedInput: { workflowId: detail.id, view: 'summary' },
                },
              ]
            : [
                {
                  action: 'user.manual_action',
                  reason:
                    '该节点受流程结构限制无法单步独立试跑，请先向用户确认全流程试跑的外部副作用影响范围，再决定是否执行整体草稿测试',
                },
              ];
        return {
          ok: false,
          summary: scope.message,
          data: {
            workflowId: detail.id,
            testNodeId: input.testNodeId,
            canTestSingleNode: false,
            code: scope.code,
            message: scope.message,
          },
          nextSteps,
        };
      }
      const executionNodes = scope.nodes.map((n) => {
        const cfg = detail.business.nodes[n.id];
        return {
          id: n.id,
          kind: n.kind,
          label: n.label,
          ...(cfg?.kind === 'agent' ? { agentCode: cfg.agentCode } : {}),
        };
      });
      return {
        ok: true,
        summary: `试跑节点「${scope.target.label}」将顺序执行 ${executionNodes.length} 个节点（含必要上游依赖），且会真实调用外部 Agent 与工具。`,
        data: {
          workflowId: detail.id,
          targetNodeId: input.testNodeId,
          canTestSingleNode: true,
          nodeCount: executionNodes.length,
          nodesToExecute: executionNodes,
          sideEffectWarning:
            '单步试跑会真实执行上述节点及其下游之前的所有外部动作（如发邮件/写库/发起审批），请向用户确认影响范围。',
        },
      };
    }

    if (input.view === 'readiness') {
      return this.buildReadinessView(
        detail,
        triggers,
        diagnostics,
        availableAgentCodes,
        currentUser,
      );
    }

    const blueprint = canvasAndBusinessToBlueprint({
      name: detail.name,
      canvas: detail.canvas,
      business: detail.business,
      triggers: sanitizedTriggers.map((t) => ({
        name: t.name,
        type: t.type,
        enabled: t.enabled,
        config: t.config,
      })),
    });

    if (input.view === 'nodes') {
      const targetIds = new Set(input.nodeIds ?? []);
      const startId = blueprint.start?.id ?? 'start';
      const endId = blueprint.end?.id ?? 'end';

      const allViewNodes: Array<Record<string, unknown>> = [
        ...(blueprint.start
          ? [{ id: startId, kind: 'start', ...blueprint.start }]
          : []),
        ...blueprint.nodes.map((n) => n as unknown as Record<string, unknown>),
        ...(blueprint.end
          ? [{ id: endId, kind: 'end', ...blueprint.end }]
          : []),
      ];

      const filteredNodes =
        targetIds.size > 0
          ? allViewNodes.filter((n) => targetIds.has(String(n.id)))
          : allViewNodes;

      const visibilityMap = computeVariableVisibility(
        detail.canvas,
        detail.business,
      );
      const visibleVariablesByNode: Record<string, string[]> = {};
      for (const node of filteredNodes) {
        const nodeId = String(node.id);
        visibleVariablesByNode[nodeId] = (visibilityMap[nodeId] ?? []).map(
          (v) => v.token,
        );
      }

      return {
        ok: true,
        summary: `已返回工作流「${detail.name}」的 ${filteredNodes.length} 个节点详细配置及可见变量白名单。`,
        data: {
          workflowId: detail.id,
          name: detail.name,
          draftRevision: detail.draftRevision,
          nodes: filteredNodes,
          visibleVariablesByNode,
        },
        diagnostics,
      };
    }

    return {
      ok: true,
      summary: `已返回工作流「${detail.name}」的声明式蓝图（草稿修订 #${detail.draftRevision}）。`,
      data: {
        workflowId: detail.id,
        editorUrl: `/workflows/${detail.id}`,
        draftRevision: detail.draftRevision,
        publishedVersionLabel: detail.publishedVersionLabel,
        hasUnpublishedChanges: detail.hasUnpublishedChanges,
        triggersMeta: sanitizedTriggers.map((t) => ({
          name: t.name,
          hasSecret: t.hasSecret,
        })),
        blueprint,
      },
      diagnostics,
      nextSteps: [
        {
          action: 'workflow.blueprint.patch',
          reason: '局部调整节点、连线或触发器时使用 patch，无需重传整张蓝图',
          suggestedInput: {
            workflowId: detail.id,
            expectedDraftRevision: detail.draftRevision,
          },
        },
      ],
    };
  }

  async listRuns(
    input: z.infer<typeof listRunsInputSchema>,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<AxResponse<Record<string, unknown>>> {
    const fromDate = input.from ? new Date(input.from) : undefined;
    const toDate = input.to ? new Date(input.to) : undefined;

    const result = await this.projection.listRunsGlobal(
      {
        workflowId: input.workflowId,
        keyword: input.keyword,
        status: input.status,
        kind: input.kind,
        source: input.source,
        from: fromDate,
        to: toDate,
        limit: input.limit,
        offset: input.offset,
      },
      currentUser,
    );

    const items = result.items.map((r) => ({
      runId: r.runId,
      workflowId: r.workflowId,
      workflowName: r.workflowName,
      workflowVersion: r.versionLabel ?? `v${r.workflowVersion}`,
      kind: r.kind,
      source: r.source,
      status: r.status,
      businessIdentifier: r.businessIdentifier,
      reasonForIncompletion: r.reasonForIncompletion,
      createdAt:
        r.createdAt instanceof Date
          ? r.createdAt.toISOString()
          : String(r.createdAt),
      durationMs:
        r.startTime && r.endTime && r.endTime >= r.startTime
          ? r.endTime - r.startTime
          : null,
      executionUrl: `/executions?runId=${r.runId}`,
    }));

    const shouldFetchTriggers =
      input.includeTriggerRecords === true ||
      (Boolean(input.workflowId) && items.length === 0 && input.offset === 0);

    let triggerRecordsView:
      | Array<{
          id: string;
          triggerName: string | null;
          source: string;
          status: string;
          reason: string | null;
          runId: string | null;
          createdAt: string;
        }>
      | undefined;

    let triggerDiagnosis: string | undefined;

    if (shouldFetchTriggers) {
      const rawRecords = await this.triggers
        .listRecords(
          {
            workflowId: input.workflowId,
            source: input.source,
            from: fromDate,
            to: toDate,
            limit: Math.min(input.limit, 20),
          },
          currentUser,
        )
        .catch(() => null);

      if (rawRecords) {
        const filteredRecords = rawRecords.filter((rec) => {
          if (input.source && rec.source !== input.source) return false;
          const ts =
            rec.createdAt instanceof Date
              ? rec.createdAt.getTime()
              : new Date(String(rec.createdAt)).getTime();
          if (fromDate && ts < fromDate.getTime()) return false;
          if (toDate && ts > toDate.getTime()) return false;
          return true;
        });

        triggerRecordsView = filteredRecords.map((rec) => ({
          id: rec.id,
          triggerName: rec.triggerName,
          source: rec.source,
          status: rec.status,
          reason: rec.reason,
          runId: rec.runId,
          createdAt:
            rec.createdAt instanceof Date
              ? rec.createdAt.toISOString()
              : String(rec.createdAt),
        }));

        const rejected = triggerRecordsView.filter((r) => r.status === 'rejected');
        const unknown = triggerRecordsView.filter((r) => r.status === 'unknown');
        if (rejected.length > 0 || unknown.length > 0) {
          triggerDiagnosis = `近期待查触发记录中存在 ${rejected.length} 条拒绝记录、${unknown.length} 条启动结果待核对记录，说明触发请求在进入引擎前/时受阻。`;
        } else if (triggerRecordsView.length === 0) {
          triggerDiagnosis = '指定范围内既无运行记录，也无触发受理记录（可能触发器未启用、工作流停用或未到触发时间）。';
        }
      }
    }

    const summary =
      items.length > 0
        ? `共检索到 ${result.total} 条运行记录（本次返回 ${items.length} 条）。`
        : triggerDiagnosis
          ? `未检索到运行记录（0 条）。${triggerDiagnosis}`
          : '共检索到 0 条运行记录。';

    const nextSteps: AxNextStep[] = [];
    if (items.length > 0) {
      nextSteps.push({
        action: 'workflow.run.inspect',
        reason: '按 runId 查看摘要、失败原因或生成产物',
        suggestedInput: { runId: items[0].runId, view: 'summary' },
      });
    } else if (input.workflowId) {
      nextSteps.push({
        action: 'workflow.get',
        reason: '检查该工作流的触发器启用状态、输入兼容性与后台授权就绪情况',
        suggestedInput: { workflowId: input.workflowId, view: 'readiness' },
      });
    }

    return {
      ok: true,
      summary,
      data: {
        items,
        total: result.total,
        limit: result.limit,
        offset: result.offset,
        hasMore: result.offset + items.length < result.total,
        ...(triggerRecordsView !== undefined
          ? { triggerRecords: triggerRecordsView }
          : {}),
        ...(triggerDiagnosis ? { triggerDiagnosis } : {}),
      },
      ...(nextSteps.length > 0 ? { nextSteps } : {}),
    };
  }

  async inspectRun(
    input: z.infer<typeof inspectRunInputSchema>,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
  ): Promise<AxResponse<Record<string, unknown>>> {
    const run = await this.projection.getRun(input.runId, currentUser);

    const fullTasks = run.tasks.map((t) => ({
      taskId: t.taskId,
      nodeId: t.referenceTaskName,
      taskType: t.taskType,
      status: t.status,
      durationMs:
        t.startTime && t.endTime && t.endTime >= t.startTime
          ? t.endTime - t.startTime
          : null,
      ...(t.reasonForIncompletion ? { error: t.reasonForIncompletion } : {}),
      ...(t.outputData && Object.keys(t.outputData).length > 0
        ? { output: t.outputData }
        : {}),
    }));

    const nextSteps = classifyRunFailureNextSteps({
      workflowId: run.workflowId,
      status: run.status,
      reasonForIncompletion: run.reasonForIncompletion,
      pendingInterventionQuestion: run.pendingIntervention?.question ?? null,
      tasks: fullTasks,
    });

    if (input.view === 'artifacts') {
      const artifacts: Array<Record<string, unknown>> = [];
      const queryErrors: Array<{
        taskId: string;
        nodeId: string;
        message: string;
      }> = [];
      const unavailableReasons: Array<{
        taskId: string;
        nodeId: string;
        reason: string;
      }> = [];
      let queriedTaskCount = 0;
      let failedTaskCount = 0;
      let unavailableTaskCount = 0;

      if (this.sessionService) {
        const agentTasks = run.tasks.filter(
          (t) =>
            t.taskId &&
            (t.taskType === 'workbench_agent' || t.taskType === 'SIMPLE'),
        );
        queriedTaskCount = agentTasks.length;
        for (const t of agentTasks) {
          try {
            const res = await this.sessionService.listTaskOutputs(
              run.runId,
              t.taskId!,
              currentUser,
              userContext,
            );
            if (res.available === false) {
              unavailableTaskCount += 1;
              unavailableReasons.push({
                taskId: t.taskId!,
                nodeId: t.referenceTaskName ?? '',
                reason: res.unavailableReason ?? '当前平台未开放执行产物查询能力',
              });
            }
            for (const item of res.items) {
              artifacts.push({
                ...item,
                nodeId: t.referenceTaskName,
                taskId: t.taskId,
                downloadPath: `/api/runs/${run.runId}/tasks/${t.taskId}/outputs/${item.outputId}/download`,
              });
            }
          } catch (error) {
            failedTaskCount += 1;
            queryErrors.push({
              taskId: t.taskId!,
              nodeId: t.referenceTaskName ?? '',
              message: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }

      const succeededTaskCount =
        queriedTaskCount - failedTaskCount - unavailableTaskCount;

      const artifactQueryStatus:
        | 'complete'
        | 'partial_error'
        | 'unavailable'
        | 'failed' =
        queriedTaskCount > 0 && succeededTaskCount === 0
          ? failedTaskCount > 0
            ? 'failed'
            : 'unavailable'
          : failedTaskCount > 0 || unavailableTaskCount > 0
            ? 'partial_error'
            : 'complete';

      const summary =
        artifactQueryStatus === 'failed'
          ? `运行 ${run.runId} 的产物查询未获取到任何有效结果（${failedTaskCount}/${queriedTaskCount} 个任务失败${
              unavailableTaskCount > 0
                ? `，${unavailableTaskCount}/${queriedTaskCount} 个任务能力不可用`
                : ''
            }），无法确认是否生成产物。`
          : artifactQueryStatus === 'unavailable'
            ? `当前平台未开放执行产物查询能力或缺少远端关联，无法确认运行 ${run.runId} 是否生成产物（请勿误判为 0 个产物）。`
            : artifactQueryStatus === 'partial_error'
              ? `运行 ${run.runId} 已查到 ${artifacts.length} 个产物，但有 ${failedTaskCount + unavailableTaskCount}/${queriedTaskCount} 个任务查询受限或失败，结果可能不完整。`
              : `运行 ${run.runId} 共产生 ${artifacts.length} 个业务产物。`;

      return {
        ok:
          artifactQueryStatus !== 'failed' &&
          artifactQueryStatus !== 'unavailable',
        summary,
        data: {
          runId: run.runId,
          workflowId: run.workflowId,
          workflowName: run.workflowName,
          status: run.status,
          artifactQueryStatus,
          queriedTaskCount,
          failedTaskCount,
          unavailableTaskCount,
          ...(queryErrors.length > 0 ? { queryErrors } : {}),
          ...(unavailableReasons.length > 0 ? { unavailableReasons } : {}),
          artifacts,
          output: run.output,
          executionUrl: `/executions?runId=${run.runId}`,
        },
        nextSteps,
      };
    }

    if (input.view === 'failures') {
      const failedTasks = fullTasks.filter((t) =>
        ['FAILED', 'FAILED_WITH_TERMINAL_ERROR', 'TIMED_OUT'].includes(
          t.status ?? '',
        ),
      );
      return {
        ok: !['FAILED', 'TIMED_OUT'].includes(run.status),
        summary:
          failedTasks.length > 0
            ? `运行 ${run.runId} 共有 ${failedTasks.length} 个异常步骤。`
            : `运行 ${run.runId} 当前无失败步骤（状态：${run.status}）。`,
        data: {
          runId: run.runId,
          workflowId: run.workflowId,
          workflowName: run.workflowName,
          status: run.status,
          reasonForIncompletion: run.reasonForIncompletion,
          pendingIntervention: run.pendingIntervention ?? null,
          failedTasks,
          executionUrl: `/executions?runId=${run.runId}`,
        },
        nextSteps,
      };
    }

    if (input.view === 'nodes') {
      const targetIds = new Set(input.nodeIds ?? []);
      const filtered =
        targetIds.size > 0
          ? fullTasks.filter((t) => {
              const base = (t.nodeId ?? '').replace(/(__\d+)+$/, '');
              return (
                (t.nodeId && targetIds.has(t.nodeId)) || targetIds.has(base)
              );
            })
          : fullTasks;
      return {
        ok: !['FAILED', 'TIMED_OUT'].includes(run.status),
        summary: `已返回运行 ${run.runId} 的 ${filtered.length} 个节点执行明细。`,
        data: {
          runId: run.runId,
          workflowId: run.workflowId,
          status: run.status,
          tasks: filtered,
          executionUrl: `/executions?runId=${run.runId}`,
        },
        nextSteps,
      };
    }

    if (input.view === 'full') {
      return {
        ok: !['FAILED', 'TIMED_OUT'].includes(run.status),
        summary: `运行 ${run.runId} 当前状态为 ${run.status}（完整返回 ${fullTasks.length} 个步骤）。`,
        data: {
          runId: run.runId,
          workflowId: run.workflowId,
          workflowName: run.workflowName,
          kind: run.kind,
          status: run.status,
          output: run.output,
          reasonForIncompletion: run.reasonForIncompletion,
          pendingIntervention: run.pendingIntervention ?? null,
          tasks: fullTasks,
          executionUrl: `/executions?runId=${run.runId}`,
        },
        nextSteps,
      };
    }

    return {
      ok: !['FAILED', 'TIMED_OUT'].includes(run.status),
      summary: `运行 ${run.runId} 当前状态为 ${run.status}（共 ${fullTasks.length} 个步骤）。`,
      data: {
        runId: run.runId,
        workflowId: run.workflowId,
        workflowName: run.workflowName,
        kind: run.kind,
        status: run.status,
        durationMs:
          run.startTime && run.endTime && run.endTime >= run.startTime
            ? run.endTime - run.startTime
            : null,
        output: run.output,
        reasonForIncompletion: run.reasonForIncompletion,
        pendingIntervention: run.pendingIntervention ?? null,
        steps: fullTasks.map((t) => ({
          nodeId: t.nodeId,
          taskType: t.taskType,
          status: t.status,
          durationMs: t.durationMs,
          ...(t.error ? { error: t.error } : {}),
        })),
        executionUrl: `/executions?runId=${run.runId}`,
      },
      nextSteps: [
        ...nextSteps,
        {
          action: 'workflow.run.inspect',
          reason: '如需下载文件或查看某节点完整正文，可切换 view="artifacts" 或 view="nodes"',
          when: '用户索要报告/文件产物或需排查节点明细时',
          suggestedInput: { runId: run.runId, view: 'artifacts' },
        },
      ],
    };
  }

  private async buildReadinessView(
    detail: Awaited<ReturnType<WorkflowsService['get']>>,
    triggers: Awaited<ReturnType<TriggersService['listForWorkflow']>>,
    draftDiagnostics: AxDiagnosticsSummary,
    availableAgentCodes: string[] | null,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<AxResponse<Record<string, unknown>>> {
    const row = await this.workflows.requireRow(detail.id, currentUser);
    const snapshot = row.publishedSnapshot
      ? {
          canvas: row.publishedSnapshot.canvas,
          business: row.publishedSnapshot.business,
        }
      : null;

    const publishedDiagnostics = snapshot
      ? buildAxDiagnostics({
          workflowId: detail.id,
          canvas: snapshot.canvas,
          business: snapshot.business,
          availableAgentCodes,
        })
      : null;

    const triggerChecks = triggers.map((t) => {
      let compatible = true;
      let compatibilityError: string | null = null;
      try {
        assertTriggerCompatible(t.type, t.config, snapshot, t.name);
      } catch (err) {
        compatible = false;
        compatibilityError =
          err instanceof Error ? err.message : String(err);
      }

      let nextSchedules: Array<{
        at: string;
        localDateTime: string;
        weekday: string;
      }> = [];
      if (t.type === 'schedule' && compatible) {
        try {
          const sched = scheduleConfigSchema.parse(t.config);
          nextSchedules = previewSchedule(sched.cronExpression, sched.zoneId);
        } catch {
          // ignore preview error if already flagged
        }
      }

      return {
        name: t.name,
        type: t.type,
        enabled: t.enabled,
        compatible,
        compatibilityError,
        ...(nextSchedules.length > 0 ? { nextSchedules } : {}),
      };
    });

    const hasAutoTrigger = triggers.some(
      (t) => t.type === 'schedule' || t.type === 'webhook' || t.type === 'event',
    );
    const enabledAutoTriggers = triggerChecks.filter(
      (t) =>
        (t.type === 'schedule' || t.type === 'webhook' || t.type === 'event') &&
        t.enabled,
    );

    let delegationStatus: string | null = null;
    let delegationExpiresAt: string | null = null;
    if (this.delegations) {
      const del = await this.delegations
        .getStatus(detail.id, currentUser)
        .catch(() => null);
      delegationStatus = del?.delegation?.status ?? null;
      delegationExpiresAt = del?.delegation?.expiresAt ?? null;
    }

    const recentRuns = await this.projection
      .listRunsGlobal({ workflowId: detail.id, limit: 1 }, currentUser)
      .catch(() => ({ items: [] as Array<{ runId: string; status: string }> }));
    const latestRun = recentRuns.items[0] ?? null;

    const blockers: string[] = [];
    if (!detail.publishedVersionLabel || !snapshot) {
      blockers.push('工作流尚未发布正式版本');
    }
    if (!detail.enabled) {
      blockers.push('工作流当前已停用');
    }
    if (publishedDiagnostics && !publishedDiagnostics.canPublish) {
      blockers.push(
        `当前正式版本存在 ${publishedDiagnostics.errorCount} 个阻断校验错误`,
      );
    }
    if (publishedDiagnostics?.agentVerification === 'has_missing') {
      const missingMsgs = publishedDiagnostics.warnings
        .filter((w) => w.code === 'AGENT_NOT_IN_CATALOG')
        .map((w) => w.message);
      blockers.push(
        missingMsgs.length > 0
          ? missingMsgs.join('；')
          : '当前正式版本引用的 Agent 在可用目录中不存在',
      );
    }
    if (hasAutoTrigger && enabledAutoTriggers.length === 0) {
      blockers.push('已配置自动触发器但尚未启用');
    }
    for (const tc of triggerChecks) {
      if (tc.enabled && !tc.compatible) {
        blockers.push(
          `触发器「${tc.name}」与当前正式版输入不兼容：${tc.compatibilityError}`,
        );
      }
    }
    if (hasAutoTrigger && delegationStatus !== 'approved') {
      blockers.push(
        delegationStatus === 'expired'
          ? '后台离线委托已过期，需重新「申请后台授权」'
          : '尚未完成后台离线委托「申请后台授权」',
      );
    }

    // P1-3: 校验草稿定义与已启用触发器的发布兼容性（与 WorkflowsService.publish 保持一致）
    const draftSnapshot = { canvas: detail.canvas, business: detail.business };
    const draftTriggerIssues: typeof draftDiagnostics.errors = [];
    for (const t of triggers) {
      if (!t.enabled) continue;
      try {
        assertTriggerCompatible(t.type, t.config, draftSnapshot, t.name);
      } catch (err) {
        draftTriggerIssues.push({
          severity: 'error',
          code: 'TRIGGER_INPUT_INCOMPATIBLE',
          message: err instanceof Error ? err.message : String(err),
          fixHint:
            '请为新增或修改的必填启动输入配置触发器静态入参/映射，或先停用对应触发器后再发布。',
        });
      }
    }
    const draftIssues = [...draftDiagnostics.errors, ...draftTriggerIssues];
    const draftReadyToPublish =
      draftDiagnostics.canPublish && draftTriggerIssues.length === 0;

    const agentsVerified = publishedDiagnostics?.agentVerification === 'verified';
    const agentsUnverified =
      publishedDiagnostics?.agentVerification === 'unverified';

    const publishedReadyForManualRun = Boolean(
      detail.publishedVersionLabel &&
        snapshot &&
        detail.enabled &&
        publishedDiagnostics?.canPublish &&
        agentsVerified,
    );
    const publishedReadyForAutoRun = Boolean(
      publishedReadyForManualRun &&
        enabledAutoTriggers.length > 0 &&
        enabledAutoTriggers.every((t) => t.compatible) &&
        delegationStatus === 'approved',
    );

    const unverifiedChecks: string[] = [];
    const unknownPlatformConditions = [
      '外部应用（如 Studio/OA）的运行时权限与免交互授权状态需以实际平台执行结果为准（unknown）',
      '进程内调度器运行状态需以实际触发记录为准（unknown）',
    ];
    if (
      agentsUnverified ||
      (!publishedDiagnostics && draftDiagnostics.agentVerification === 'unverified')
    ) {
      const msg =
        '未能连接 Agent 目录或目录为空，无法确认正式版本引用的 Agent 是否已在 Explore 安装（unverified）';
      unverifiedChecks.push(msg);
      unknownPlatformConditions.push(msg);
    }

    const readinessStatus: 'ready' | 'blocked' | 'unverified' =
      blockers.length > 0
        ? 'blocked'
        : agentsUnverified
          ? 'unverified'
          : 'ready';

    const draftHint = !draftReadyToPublish
      ? `；另检测到未发布草稿存在 ${draftIssues.length} 个待修复项（不影响当前线上正式版运行判断）`
      : '';

    const summary =
      readinessStatus === 'ready' && publishedReadyForAutoRun
        ? `工作流「${detail.name}」的本地发布、Agent 核验、触发与后台授权条件已满足（外部应用运行时权限与调度器状态需以实际执行为准）${draftHint}。`
        : readinessStatus === 'unverified'
          ? `工作流「${detail.name}」因 Agent 目录不可访问暂无法核验，不能确认${
              hasAutoTrigger ? '自动' : '手动'
            }运行就绪${draftHint}。`
          : `工作流「${detail.name}」${
              blockers.length > 0
                ? `存在 ${blockers.length} 项正式运行待处理条件：${blockers.join('；')}`
                : '当前满足手动运行正式版条件'
            }${draftHint}。`;

    return {
      ok: true,
      summary,
      data: {
        workflowId: detail.id,
        name: detail.name,
        readinessStatus,
        draftReadyToPublish,
        publishedReadyForManualRun,
        publishedReadyForAutoRun,
        readyForManualRun: publishedReadyForManualRun,
        readyForAutoRun: publishedReadyForAutoRun,
        blockers,
        unverifiedChecks,
        draftIssues,
        checks: {
          publishedVersionLabel: detail.publishedVersionLabel,
          enabled: detail.enabled,
          hasUnpublishedChanges: detail.hasUnpublishedChanges,
          draftAgentVerification: draftDiagnostics.agentVerification,
          publishedAgentVerification:
            publishedDiagnostics?.agentVerification ?? null,
          triggers: triggerChecks,
          delegation: {
            requiredForAutoRun: hasAutoTrigger,
            status: delegationStatus,
            expiresAt: delegationExpiresAt,
          },
          latestRun: latestRun
            ? { runId: latestRun.runId, status: latestRun.status }
            : null,
          unknownPlatformConditions,
        },
        editorUrl: `/workflows/${detail.id}`,
      },
    };
  }

  private async tryLoadAgentCodes(
    userContext?: GatewayUserContext | null,
  ): Promise<string[] | null> {
    try {
      const agents = await this.workbench.listAgents({ userContext });
      return agents.map((a) => a.id);
    } catch {
      return null;
    }
  }
}
