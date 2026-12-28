import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { GatewayUserContext } from '@basilos-ai/workbench-sdk';
import {
  applyBlueprintPatch,
  blueprintPatchOpSchema,
  blueprintToCanvasAndBusiness,
  canvasAndBusinessToBlueprint,
  computeVariableVisibility,
  getNodeTestScope,
  sanitizeTriggerConfigForTransfer,
  stableSerialize,
  summarizePublishChanges,
  summarizeTriggerChanges,
  workflowBlueprintSchema,
  type BlueprintPatchOp,
  type BlueprintTrigger,
  type JsonValue,
  type SchemaField,
  type WorkflowBlueprint,
} from '@workbench-workflow/contracts';
import { and, desc, eq, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DATABASE, type Database } from '../common/database/database.module.js';
import {
  axIdempotencyRecords,
  workflowTriggers,
  workflows,
} from '../common/database/schema.js';
import { ExecutionProjectionService } from '../executions/execution-projection.service.js';
import { ExecutionSessionService } from '../executions/execution-session.service.js';
import { ExecutionsService } from '../executions/executions.service.js';
import {
  WORKBENCH_PORT,
  type WorkbenchPort,
  type WorkbenchUserIdentity,
} from '../integrations/workbench/workbench.port.js';
import {
  parseCronExpression,
  previewSchedule,
} from '../triggers/cron-schedule.js';
import { TriggersService } from '../triggers/triggers.service.js';
import {
  assertTriggerCompatible,
  manualConfigSchema,
  scheduleConfigSchema,
  webhookConfigSchema,
} from '../workflows/trigger-compatibility.js';
import { WorkflowDelegationsService } from '../workflows/workflow-delegations.service.js';
import { WorkflowsService } from '../workflows/workflows.service.js';
import {
  buildAxDiagnostics,
  classifyRunFailureNextSteps,
  type AxNextStep,
  type AxResponse,
} from './ax-envelope.js';
import { AX_TEMPLATE_INDEX, getAxGuide } from './ax-guides.js';

const inspectContextInputSchema = z
  .object({
    keyword: z.string().trim().max(200).optional(),
    agentKeyword: z.string().trim().max(200).optional(),
    limit: z.number().int().min(1).max(50).default(20),
  })
  .strict();

const getWorkflowInputSchema = z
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

const saveBlueprintInputSchema = z
  .object({
    workflowId: z.string().uuid().optional(),
    expectedDraftRevision: z.number().int().nonnegative().optional(),
    dryRun: z.boolean().optional(),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
    blueprint: workflowBlueprintSchema,
  })
  .strict();

const patchBlueprintInputSchema = z
  .object({
    workflowId: z.string().uuid(),
    expectedDraftRevision: z.number().int().nonnegative().optional(),
    dryRun: z.boolean().optional(),
    relayout: z.boolean().optional(),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
    operations: z.array(blueprintPatchOpSchema).min(1),
  })
  .strict();

const publishWorkflowInputSchema = z
  .object({
    workflowId: z.string().uuid(),
    bump: z.enum(['major', 'minor', 'patch']).optional(),
    versionType: z.enum(['major', 'minor', 'patch']).optional(),
    expectedDraftRevision: z.number().int().positive().optional(),
    releaseNotes: z.string().trim().max(500).optional(),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
  })
  .strict();

const executeRunInputSchema = z
  .object({
    workflowId: z.string().uuid(),
    mode: z.enum(['test', 'production']).default('test'),
    expectedVersion: z.number().int().positive().optional(),
    input: z.record(z.string(), z.unknown()).default({}),
    testNodeId: z.string().min(1).optional(),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.mode === 'production' && val.testNodeId) {
      ctx.addIssue({
        code: 'custom',
        path: ['testNodeId'],
        message: '正式运行（mode="production"）不支持指定 testNodeId，单步试跑请使用 mode="test"',
      });
    }
  });

const listRunsInputSchema = z
  .object({
    workflowId: z.string().uuid().optional(),
    keyword: z.string().trim().max(200).optional(),
    status: z.string().trim().max(32).optional(),
    kind: z.enum(['production', 'test']).optional(),
    source: z
      .enum(['manual', 'trigger', 'webhook', 'schedule', 'rerun', 'capability'])
      .optional(),
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
    limit: z.number().int().min(1).max(50).default(10),
    offset: z.number().int().min(0).default(0),
  })
  .strict();

const inspectRunInputSchema = z
  .object({
    runId: z.string().uuid(),
    view: z
      .enum(['summary', 'failures', 'nodes', 'artifacts', 'full'])
      .default('summary'),
    nodeIds: z.array(z.string().min(1)).optional(),
  })
  .strict();

const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;

/**
 * 面向 Workbench Agent 的高内聚 AX 服务：
 * - 覆盖工作流创建、修改、发布、历史运行检索、就绪检查、差异解释、试跑范围预览、产物交付与分级诊断；
 * - 写操作基于 PostgreSQL `ax_idempotency_records` 实现并发安全、请求指纹绑定的幂等防重。
 */
@Injectable()
export class AxWorkflowService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly workflows: WorkflowsService,
    private readonly triggers: TriggersService,
    private readonly executions: ExecutionsService,
    private readonly projection: ExecutionProjectionService,
    @Inject(WORKBENCH_PORT) private readonly workbench: WorkbenchPort,
    @Optional() private readonly delegations?: WorkflowDelegationsService,
    @Optional() private readonly sessionService?: ExecutionSessionService,
  ) {}

  async inspectContext(
    body: unknown,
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
    const input = this.parseAxInput(inspectContextInputSchema, body, 'overview');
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
          reason: '当用户询问历史运行、昨天执行情况或某笔业务记录时检索 Run 列表',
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
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
  ): Promise<AxResponse<Record<string, unknown>>> {
    const input = this.parseAxInput(getWorkflowInputSchema, body, 'overview');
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
      const changes = summarizePublishChanges(
        { canvas: detail.canvas, business: detail.business },
        publishedSnap,
      );
      return {
        ok: true,
        summary: detail.publishedVersionLabel
          ? `草稿（修订 #${detail.draftRevision}）相对线上 v${detail.publishedVersionLabel} 共 ${changes.length} 项差异。`
          : '该工作流尚未发布过正式版本，当前全部内容为首次草稿。',
        data: {
          workflowId: detail.id,
          name: detail.name,
          draftRevision: detail.draftRevision,
          publishedVersionLabel: detail.publishedVersionLabel,
          hasUnpublishedChanges: detail.hasUnpublishedChanges,
          changesFromPublished: changes,
          editorUrl: `/workflows/${detail.id}`,
        },
        diagnostics,
      };
    }

    if (input.view === 'test_scope') {
      const scope = getNodeTestScope(detail.canvas, input.testNodeId!);
      if ('code' in scope && scope.code) {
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
          nextSteps: [
            {
              action: 'workflow.run.execute',
              reason: '该节点位于条件/并行/循环结构中，请测试整个草稿',
              suggestedInput: { workflowId: detail.id, mode: 'test', input: {} },
            },
          ],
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

  async saveBlueprint(
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
    headerIdempotencyKey?: string,
  ): Promise<AxResponse<Record<string, unknown>>> {
    const input = this.parseAxInput(
      saveBlueprintInputSchema,
      body,
      'overview',
    );
    const idempKey = input.idempotencyKey ?? headerIdempotencyKey?.trim();

    const executeSave = async (): Promise<AxResponse<Record<string, unknown>>> => {
      const existingRow = input.workflowId
        ? await this.workflows.requireRow(input.workflowId, currentUser)
        : null;

      if (existingRow) {
        if (input.expectedDraftRevision === undefined) {
          throw new BadRequestException({
            code: 'EXPECTED_DRAFT_REVISION_REQUIRED',
            message:
              '更新已有工作流必须传入 expectedDraftRevision（防止覆盖其他编辑修改）',
            fixHint: `请传入当前草稿修订号 expectedDraftRevision=${existingRow.draftRevision}，或改用 workflow.blueprint.patch。`,
          });
        }
        if (input.expectedDraftRevision !== existingRow.draftRevision) {
          throw new ConflictException({
            code: 'DRAFT_REVISION_CONFLICT',
            message: `草稿已被其他修改更新（期望修订 #${input.expectedDraftRevision}，当前实际 #${existingRow.draftRevision}）`,
          });
        }
      }

      const converted = blueprintToCanvasAndBusiness(input.blueprint);
      const validatedTriggers = this.validateBlueprintTriggers(
        converted.triggers,
      );
      if (input.blueprint.triggers !== undefined) {
        this.assertTriggersCompatibleWithSnapshot(
          validatedTriggers,
          existingRow?.publishedSnapshot ?? null,
        );
      }

      const availableAgentCodes = await this.tryLoadAgentCodes(userContext);
      const diagnostics = buildAxDiagnostics({
        workflowId:
          input.workflowId ?? '00000000-0000-4000-8000-000000000000',
        canvas: converted.canvas,
        business: converted.business,
        availableAgentCodes,
      });

      const previousTriggers = input.workflowId
        ? await this.triggers.listForWorkflow(input.workflowId, currentUser)
        : [];
      const changesFromPreviousDraft = existingRow
        ? [
            ...summarizePublishChanges(
              { canvas: converted.canvas, business: converted.business },
              { canvas: existingRow.canvas, business: existingRow.businessConfig },
            ),
            ...(input.blueprint.triggers !== undefined
              ? summarizeTriggerChanges(
                  validatedTriggers,
                  previousTriggers.map((t) => ({
                    name: t.name,
                    type: t.type,
                    enabled: t.enabled,
                    config: sanitizeTriggerConfigForTransfer(t.config),
                  })),
                )
              : []),
          ]
        : ['首次新建工作流草稿'];

      const changesFromPublished = existingRow
        ? summarizePublishChanges(
            { canvas: converted.canvas, business: converted.business },
            existingRow.publishedSnapshot
              ? {
                  canvas: existingRow.publishedSnapshot.canvas,
                  business: existingRow.publishedSnapshot.business,
                }
              : null,
          )
        : undefined;

      if (input.dryRun) {
        return {
          ok: diagnostics.canPublish,
          summary: diagnostics.canPublish
            ? `蓝图「${converted.name}」预检通过（${converted.canvas.nodes.length} 个节点），可直接落库保存。`
            : `蓝图「${converted.name}」预检发现 ${diagnostics.errorCount} 个问题，请按 diagnostics.errors.fixHint 修复后保存。`,
          data: {
            dryRun: true,
            name: converted.name,
            nodeCount: converted.canvas.nodes.length,
            edgeCount: converted.canvas.edges.length,
            changesFromPreviousDraft,
            ...(changesFromPublished ? { changesFromPublished } : {}),
          },
          diagnostics,
        };
      }

      const result = await this.db.transaction(async (tx) => {
        let workflowId = input.workflowId;
        let draftRevision: number;
        let created = false;

        if (!workflowId) {
          const [createdRow] = await tx
            .insert(workflows)
            .values({
              name: converted.name,
              ownerUserId: currentUser?.userId ?? null,
              canvas: converted.canvas,
              businessConfig: converted.business,
            })
            .returning();
          workflowId = createdRow.id;
          draftRevision = createdRow.draftRevision;
          created = true;
        } else {
          const [updatedRow] = await tx
            .update(workflows)
            .set({
              name: converted.name,
              canvas: converted.canvas,
              businessConfig: converted.business,
              draftRevision: sql`${workflows.draftRevision} + 1`,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(workflows.id, workflowId),
                eq(workflows.draftRevision, input.expectedDraftRevision!),
              ),
            )
            .returning();
          if (!updatedRow) {
            throw new ConflictException({
              code: 'DRAFT_REVISION_CONFLICT',
              message: '草稿已被其他窗口修改，请刷新后再保存',
            });
          }
          draftRevision = updatedRow.draftRevision;
        }

        if (input.blueprint.triggers !== undefined) {
          await this.syncTriggersInTx(tx, workflowId, validatedTriggers);
        }

        return { workflowId, draftRevision, created };
      });

      return {
        ok: true,
        summary: `${result.created ? '已创建并自动排版' : '已更新并自动排版'}工作流草稿「${converted.name}」（${converted.canvas.nodes.length} 个节点，${diagnostics.canPublish ? '校验通过可发布' : `存在 ${diagnostics.errorCount} 个待修复项`}）。`,
        data: {
          workflowId: result.workflowId,
          name: converted.name,
          created: result.created,
          draftRevision: result.draftRevision,
          editorUrl: `/workflows/${result.workflowId}`,
          nodeCount: converted.canvas.nodes.length,
          edgeCount: converted.canvas.edges.length,
          changesFromPreviousDraft,
          ...(changesFromPublished ? { changesFromPublished } : {}),
        },
        diagnostics,
        nextSteps: this.buildPostSaveNextSteps(
          result.workflowId,
          result.draftRevision,
          diagnostics.canPublish,
          converted.business,
          validatedTriggers,
        ),
      };
    };

    if (!input.dryRun && idempKey) {
      return this.runWithIdempotency(
        currentUser?.userId,
        'blueprint.save',
        idempKey,
        {
          workflowId: input.workflowId ?? null,
          expectedDraftRevision: input.expectedDraftRevision ?? null,
          blueprint: input.blueprint,
        },
        executeSave,
      );
    }
    return executeSave();
  }

  async patchBlueprint(
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
    headerIdempotencyKey?: string,
  ): Promise<AxResponse<Record<string, unknown>>> {
    const input = this.parseAxInput(patchBlueprintInputSchema, body, 'patch');
    const idempKey = input.idempotencyKey ?? headerIdempotencyKey?.trim();

    const executePatch = async (): Promise<AxResponse<Record<string, unknown>>> => {
      const existingRow = await this.workflows.requireRow(
        input.workflowId,
        currentUser,
      );
      if (
        input.expectedDraftRevision !== undefined &&
        input.expectedDraftRevision !== existingRow.draftRevision
      ) {
        throw new ConflictException({
          code: 'DRAFT_REVISION_CONFLICT',
          message: `草稿已被其他修改更新（期望修订 #${input.expectedDraftRevision}，当前实际 #${existingRow.draftRevision}）`,
        });
      }

      const currentTriggers = await this.triggers.listForWorkflow(
        input.workflowId,
        currentUser,
      );

      const sanitizedPrevTriggers = currentTriggers.map((t) => ({
        name: t.name,
        type: t.type,
        enabled: t.enabled,
        config: sanitizeTriggerConfigForTransfer(t.config),
      }));

      const currentBlueprint = canvasAndBusinessToBlueprint({
        name: existingRow.name,
        canvas: existingRow.canvas,
        business: existingRow.businessConfig,
        triggers: sanitizedPrevTriggers,
      });

      let nextBlueprint: WorkflowBlueprint;
      try {
        nextBlueprint = applyBlueprintPatch(
          currentBlueprint,
          input.operations as BlueprintPatchOp[],
        );
      } catch (error) {
        throw new BadRequestException({
          code: 'AX_PATCH_ERROR',
          message: error instanceof Error ? error.message : '补丁应用失败',
          fixHint: '可调用 workflow.guide.get({ topic: "patch" }) 查看合法补丁格式。',
        });
      }

      const converted = blueprintToCanvasAndBusiness(nextBlueprint, {
        existingCanvas: existingRow.canvas,
        preserveLayout: !input.relayout,
      });
      const validatedTriggers = this.validateBlueprintTriggers(
        converted.triggers,
      );
      const hasTriggerOps = input.operations.some(
        (op) => op.op === 'upsert_trigger' || op.op === 'remove_trigger',
      );
      if (hasTriggerOps) {
        this.assertTriggersCompatibleWithSnapshot(
          validatedTriggers,
          existingRow.publishedSnapshot,
        );
      }

      const availableAgentCodes = await this.tryLoadAgentCodes(userContext);
      const diagnostics = buildAxDiagnostics({
        workflowId: existingRow.id,
        canvas: converted.canvas,
        business: converted.business,
        availableAgentCodes,
      });

      const changesFromPreviousDraft = [
        ...summarizePublishChanges(
          { canvas: converted.canvas, business: converted.business },
          { canvas: existingRow.canvas, business: existingRow.businessConfig },
        ),
        ...(hasTriggerOps
          ? summarizeTriggerChanges(validatedTriggers, sanitizedPrevTriggers)
          : []),
      ];
      const changesFromPublished = summarizePublishChanges(
        { canvas: converted.canvas, business: converted.business },
        existingRow.publishedSnapshot
          ? {
              canvas: existingRow.publishedSnapshot.canvas,
              business: existingRow.publishedSnapshot.business,
            }
          : null,
      );

      if (input.dryRun) {
        return {
          ok: diagnostics.canPublish,
          summary: diagnostics.canPublish
            ? `补丁预检通过，应用后共 ${converted.canvas.nodes.length} 个节点。`
            : `补丁预检发现 ${diagnostics.errorCount} 个阻塞项，请按 diagnostics.errors.fixHint 调整。`,
          data: {
            dryRun: true,
            workflowId: existingRow.id,
            appliedOps: input.operations.length,
            changesFromPreviousDraft,
            changesFromPublished,
          },
          diagnostics,
        };
      }

      const expectedRev =
        input.expectedDraftRevision ?? existingRow.draftRevision;

      const draftRevision = await this.db.transaction(async (tx) => {
        const [updatedRow] = await tx
          .update(workflows)
          .set({
            name: converted.name,
            canvas: converted.canvas,
            businessConfig: converted.business,
            draftRevision: sql`${workflows.draftRevision} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(workflows.id, existingRow.id),
              eq(workflows.draftRevision, expectedRev),
            ),
          )
          .returning();
        if (!updatedRow) {
          throw new ConflictException({
            code: 'DRAFT_REVISION_CONFLICT',
            message: '草稿已被其他窗口修改，请刷新后再保存',
          });
        }
        if (hasTriggerOps) {
          await this.syncTriggersInTx(tx, existingRow.id, validatedTriggers);
        }
        return updatedRow.draftRevision;
      });

      return {
        ok: true,
        summary: `已应用 ${input.operations.length} 项增量修改${
          input.relayout ? '并重新排版' : '（已保留原有画布坐标）'
        }（草稿修订 #${draftRevision}，${diagnostics.canPublish ? '校验通过' : `存在 ${diagnostics.errorCount} 个待修复项`}）。`,
        data: {
          workflowId: existingRow.id,
          name: converted.name,
          draftRevision,
          editorUrl: `/workflows/${existingRow.id}`,
          nodeCount: converted.canvas.nodes.length,
          edgeCount: converted.canvas.edges.length,
          changesFromPreviousDraft,
          changesFromPublished,
        },
        diagnostics,
        nextSteps: this.buildPostSaveNextSteps(
          existingRow.id,
          draftRevision,
          diagnostics.canPublish,
          converted.business,
          validatedTriggers,
        ),
      };
    };

    if (!input.dryRun && idempKey) {
      return this.runWithIdempotency(
        currentUser?.userId,
        'blueprint.patch',
        idempKey,
        {
          workflowId: input.workflowId,
          expectedDraftRevision: input.expectedDraftRevision ?? null,
          relayout: input.relayout ?? false,
          operations: input.operations,
        },
        executePatch,
      );
    }
    return executePatch();
  }

  async publishWorkflow(
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
    headerIdempotencyKey?: string,
  ): Promise<AxResponse<Record<string, unknown>>> {
    const input = this.parseAxInput(
      publishWorkflowInputSchema,
      body,
      'overview',
    );
    const idempKey = input.idempotencyKey ?? headerIdempotencyKey?.trim();

    const executePublish = async (): Promise<AxResponse<Record<string, unknown>>> => {
      const detail = await this.workflows.get(input.workflowId, currentUser);
      if (
        input.expectedDraftRevision !== undefined &&
        input.expectedDraftRevision !== detail.draftRevision
      ) {
        throw new ConflictException({
          code: 'DRAFT_REVISION_CONFLICT',
          message: `草稿已更新（期望修订 #${input.expectedDraftRevision}，当前实际 #${detail.draftRevision}），请先确认最新草稿后再发布`,
        });
      }

      const availableAgentCodes = await this.tryLoadAgentCodes(userContext);
      const diagnostics = buildAxDiagnostics({
        workflowId: detail.id,
        canvas: detail.canvas,
        business: detail.business,
        availableAgentCodes,
      });

      if (!diagnostics.canPublish) {
        return {
          ok: false,
          summary: `工作流「${detail.name}」存在 ${diagnostics.errorCount} 个阻断错误，暂不可发布。`,
          data: {
            workflowId: detail.id,
            editorUrl: `/workflows/${detail.id}`,
          },
          diagnostics,
          nextSteps: [
            {
              action: 'workflow.blueprint.patch',
              reason: '根据 diagnostics.errors.fixHint 修复后重试发布',
              suggestedInput: {
                workflowId: detail.id,
                expectedDraftRevision: detail.draftRevision,
              },
            },
          ],
        };
      }

      const bump = input.bump ?? input.versionType ?? 'patch';
      const published = await this.workflows.publish(detail.id, currentUser, {
        bump,
        expectedDraftRevision: input.expectedDraftRevision ?? detail.draftRevision,
        ...(input.releaseNotes ? { releaseNotes: input.releaseNotes } : {}),
      });

      const triggers = await this.triggers.listForWorkflow(detail.id, currentUser);
      const hasAutoTrigger = triggers.some(
        (t) => t.type === 'schedule' || t.type === 'webhook',
      );
      let delegationReady = true;
      if (hasAutoTrigger && this.delegations) {
        const delState = await this.delegations
          .getStatus(detail.id, currentUser)
          .catch(() => null);
        delegationReady = delState?.delegation?.status === 'approved';
      }

      const extraWarnings = [...diagnostics.warnings];
      const advice = this.buildRunInputAdvice(detail.business);
      const nextSteps: AxNextStep[] = [
        {
          action: 'workflow.run.execute',
          reason: advice.requiredFields.length
            ? `可按正式版运行验证；需向用户收集必填输入（${advice.requiredFields.map((f) => f.name).join(', ')}）（注意：运行会触发真实外部工具操作）`
            : '可按正式版运行一次以验证全链路效果（注意：运行会触发真实外部工具操作）',
          when: '用户希望立即验证时',
          suggestedInput: {
            workflowId: detail.id,
            mode: 'production',
            expectedVersion: published.version,
            input: advice.prefilledInput,
          },
        },
      ];

      if (hasAutoTrigger && !delegationReady) {
        extraWarnings.push({
          severity: 'warning',
          code: 'BACKGROUND_DELEGATION_REQUIRED',
          message: '该工作流配置了定时或 Webhook 触发器，但尚未完成后台离线委托授权',
          fixHint: '请引导用户打开工作流编辑页，在右侧属性面板点击「申请后台授权」确认一次。',
        });
        nextSteps.unshift({
          action: 'user.manual_action',
          reason: '提示用户在编辑器页面点击「申请后台授权」，否则定时/Webhook 后台运行会被拒绝',
        });
      }

      return {
        ok: true,
        summary: `工作流「${detail.name}」已成功发布为 v${published.versionLabel}（锁定草稿修订 #${detail.draftRevision}）。`,
        data: {
          workflowId: detail.id,
          name: detail.name,
          publishedVersion: published.version,
          publishedVersionLabel: published.versionLabel,
          editorUrl: `/workflows/${detail.id}`,
        },
        diagnostics: {
          ...diagnostics,
          warnings: extraWarnings,
          warningCount: extraWarnings.length,
        },
        nextSteps,
      };
    };

    if (idempKey) {
      return this.runWithIdempotency(
        currentUser?.userId,
        'publish',
        idempKey,
        {
          workflowId: input.workflowId,
          bump: input.bump ?? input.versionType ?? 'patch',
          expectedDraftRevision: input.expectedDraftRevision ?? null,
        },
        executePublish,
      );
    }
    return executePublish();
  }

  async executeRun(
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
    headerIdempotencyKey?: string,
  ): Promise<AxResponse<Record<string, unknown>>> {
    const input = this.parseAxInput(executeRunInputSchema, body, 'overview');
    const idempKey = input.idempotencyKey ?? headerIdempotencyKey?.trim();

    const doExecute = async (): Promise<AxResponse<Record<string, unknown>>> => {
      const run =
        input.mode === 'production'
          ? await this.executions.startRun(
              input.workflowId,
              {
                input: input.input,
                ...(input.expectedVersion !== undefined
                  ? { expectedVersion: input.expectedVersion }
                  : {}),
              },
              { source: 'manual' },
              currentUser,
            )
          : await this.executions.startDraftTestRun(
              input.workflowId,
              {
                input: input.input,
                ...(input.testNodeId ? { nodeId: input.testNodeId } : {}),
              },
              currentUser,
            );

      return {
        ok: true,
        summary: `已启动${input.mode === 'production' ? '正式运行' : '草稿试跑'}（将真实调用下游 Agent 与外部工具），runId=${run.runId}。`,
        data: {
          runId: run.runId,
          workflowId: run.workflowId,
          workflowVersion: run.workflowVersion,
          mode: input.mode,
          status: 'RUNNING',
          executionUrl: `/executions?runId=${run.runId}`,
        },
        nextSteps: [
          {
            action: 'workflow.run.inspect',
            reason: '查看本次运行的摘要、失败原因或生成产物',
            suggestedInput: { runId: run.runId, view: 'summary' },
          },
        ],
      };
    };

    if (idempKey) {
      return this.runWithIdempotency(
        currentUser?.userId,
        'run.execute',
        idempKey,
        {
          workflowId: input.workflowId,
          mode: input.mode,
          expectedVersion: input.expectedVersion ?? null,
          testNodeId: input.testNodeId ?? null,
          input: input.input,
        },
        doExecute,
      );
    }
    return doExecute();
  }

  async listRuns(
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<AxResponse<Record<string, unknown>>> {
    const input = this.parseAxInput(listRunsInputSchema, body, 'overview');
    const result = await this.projection.listRunsGlobal(
      {
        workflowId: input.workflowId,
        keyword: input.keyword,
        status: input.status,
        kind: input.kind,
        source: input.source,
        from: input.from ? new Date(input.from) : undefined,
        to: input.to ? new Date(input.to) : undefined,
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

    return {
      ok: true,
      summary: `共检索到 ${result.total} 条运行记录（本次返回 ${items.length} 条）。`,
      data: {
        items,
        total: result.total,
        limit: result.limit,
        offset: result.offset,
        hasMore: result.offset + items.length < result.total,
      },
      ...(items.length > 0
        ? {
            nextSteps: [
              {
                action: 'workflow.run.inspect',
                reason: '按 runId 查看摘要、失败原因或生成产物',
                suggestedInput: { runId: items[0].runId, view: 'summary' },
              },
            ],
          }
        : {}),
    };
  }

  async inspectRun(
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
  ): Promise<AxResponse<Record<string, unknown>>> {
    const input = this.parseAxInput(inspectRunInputSchema, body, 'overview');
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
      if (this.sessionService) {
        const agentTasks = run.tasks.filter(
          (t) => t.taskId && (t.taskType === 'workbench_agent' || t.taskType === 'SIMPLE'),
        );
        for (const t of agentTasks) {
          const res = await this.sessionService
            .listTaskOutputs(run.runId, t.taskId!, currentUser, userContext)
            .catch(() => ({ items: [] }));
          for (const item of res.items) {
            artifacts.push({
              ...item,
              nodeId: t.referenceTaskName,
              taskId: t.taskId,
              downloadPath: `/api/runs/${run.runId}/tasks/${t.taskId}/outputs/${item.outputId}/download`,
            });
          }
        }
      }
      return {
        ok: true,
        summary: `运行 ${run.runId} 共产生 ${artifacts.length} 个业务产物。`,
        data: {
          runId: run.runId,
          workflowId: run.workflowId,
          workflowName: run.workflowName,
          status: run.status,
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

    // 默认 summary：不返回大段任务输出正文，控制上下文消耗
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
    diagnostics: ReturnType<typeof buildAxDiagnostics>,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<AxResponse<Record<string, unknown>>> {
    const row = await this.workflows.requireRow(detail.id, currentUser);
    const snapshot = row.publishedSnapshot
      ? {
          canvas: row.publishedSnapshot.canvas,
          business: row.publishedSnapshot.business,
        }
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

      let nextSchedules: Array<{ at: string; localDateTime: string; weekday: string }> = [];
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
      (t) => t.type === 'schedule' || t.type === 'webhook',
    );
    const enabledAutoTriggers = triggerChecks.filter(
      (t) => (t.type === 'schedule' || t.type === 'webhook') && t.enabled,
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
    if (!detail.publishedVersionLabel) blockers.push('工作流尚未发布正式版本');
    if (!detail.enabled) blockers.push('工作流当前已停用');
    if (!diagnostics.canPublish) {
      blockers.push(`草稿存在 ${diagnostics.errorCount} 个阻断校验错误`);
    }
    if (hasAutoTrigger && enabledAutoTriggers.length === 0) {
      blockers.push('已配置自动触发器但尚未启用');
    }
    for (const tc of triggerChecks) {
      if (tc.enabled && !tc.compatible) {
        blockers.push(`触发器「${tc.name}」与当前正式版输入不兼容：${tc.compatibilityError}`);
      }
    }
    if (hasAutoTrigger && delegationStatus !== 'approved') {
      blockers.push(
        delegationStatus === 'expired'
          ? '后台离线委托已过期，需重新「申请后台授权」'
          : '尚未完成后台离线委托「申请后台授权」',
      );
    }

    const readyForManualRun = Boolean(
      detail.publishedVersionLabel && detail.enabled && diagnostics.canPublish,
    );
    const readyForAutoRun = Boolean(
      readyForManualRun &&
        enabledAutoTriggers.length > 0 &&
        enabledAutoTriggers.every((t) => t.compatible) &&
        delegationStatus === 'approved',
    );

    const unknownPlatformConditions = [
      '外部应用（如 Studio/OA）的运行时权限与免交互授权状态需以实际平台执行结果为准（unknown）',
    ];
    if (diagnostics.agentVerification === 'unverified') {
      unknownPlatformConditions.push(
        '未能连接 Agent 目录，无法确认相关 Agent 是否已在 Explore 安装（unknown）',
      );
    }

    return {
      ok: true,
      summary: readyForAutoRun
        ? `工作流「${detail.name}」已完全就绪，可按计划自动运行。`
        : `工作流「${detail.name}」${
            blockers.length > 0 ? `存在 ${blockers.length} 项待处理条件：${blockers.join('；')}` : '可手动运行'
          }。`,
      data: {
        workflowId: detail.id,
        name: detail.name,
        readyForManualRun,
        readyForAutoRun,
        blockers,
        checks: {
          publishedVersionLabel: detail.publishedVersionLabel,
          enabled: detail.enabled,
          hasUnpublishedChanges: detail.hasUnpublishedChanges,
          agentVerification: diagnostics.agentVerification,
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

  private async runWithIdempotency<T extends AxResponse<Record<string, unknown>>>(
    ownerUserId: string | undefined,
    action: string,
    idempotencyKey: string,
    requestPayload: unknown,
    handler: () => Promise<T>,
  ): Promise<T> {
    const owner = ownerUserId ?? 'anonymous';
    const requestHash = createHash('sha256')
      .update(stableSerialize(requestPayload))
      .digest('hex');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + IDEMPOTENCY_TTL_MS);

    // 清理已过期的同主键占位，防止过期键长期占用
    await this.db
      .delete(axIdempotencyRecords)
      .where(
        and(
          eq(axIdempotencyRecords.ownerUserId, owner),
          eq(axIdempotencyRecords.action, action),
          eq(axIdempotencyRecords.idempotencyKey, idempotencyKey),
          lt(axIdempotencyRecords.expiresAt, now),
        ),
      );

    const [claimed] = await this.db
      .insert(axIdempotencyRecords)
      .values({
        ownerUserId: owner,
        action,
        idempotencyKey,
        requestHash,
        status: 'processing',
        responseJson: null,
        expiresAt,
      })
      .onConflictDoNothing()
      .returning();

    if (!claimed) {
      const [existing] = await this.db
        .select()
        .from(axIdempotencyRecords)
        .where(
          and(
            eq(axIdempotencyRecords.ownerUserId, owner),
            eq(axIdempotencyRecords.action, action),
            eq(axIdempotencyRecords.idempotencyKey, idempotencyKey),
          ),
        )
        .limit(1);

      if (existing) {
        if (existing.requestHash !== requestHash) {
          throw new ConflictException({
            code: 'IDEMPOTENCY_CONFLICT',
            message:
              '相同 idempotencyKey 不能用于不同的工作流或请求参数，请更换新的 idempotencyKey',
          });
        }
        if (existing.status === 'completed' && existing.responseJson) {
          return existing.responseJson as unknown as T;
        }
        throw new ConflictException({
          code: 'IDEMPOTENCY_IN_PROGRESS',
          message: '相同 idempotencyKey 的请求正在处理中，请稍后重试或查询结果',
        });
      }
    }

    try {
      const result = await handler();
      await this.db
        .update(axIdempotencyRecords)
        .set({
          status: 'completed',
          responseJson: result as unknown as Record<string, unknown>,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(axIdempotencyRecords.ownerUserId, owner),
            eq(axIdempotencyRecords.action, action),
            eq(axIdempotencyRecords.idempotencyKey, idempotencyKey),
          ),
        );
      return result;
    } catch (error) {
      await this.db
        .delete(axIdempotencyRecords)
        .where(
          and(
            eq(axIdempotencyRecords.ownerUserId, owner),
            eq(axIdempotencyRecords.action, action),
            eq(axIdempotencyRecords.idempotencyKey, idempotencyKey),
            eq(axIdempotencyRecords.status, 'processing'),
          ),
        )
        .catch(() => {});
      throw error;
    }
  }

  private parseAxInput<T extends z.ZodTypeAny>(
    schema: T,
    body: unknown,
    guideTopic: string,
  ): z.infer<T> {
    const parsed = schema.safeParse(body ?? {});
    if (parsed.success) {
      return parsed.data;
    }
    throw new BadRequestException({
      code: 'AX_INVALID_INPUT',
      message: '请求参数格式不合法，请按 issues 修正后重试',
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.') || '(root)',
        message: issue.message,
      })),
      fixHint: `可调用 workflow.guide.get({ topic: "${guideTopic}" }) 查看合法结构与示例。`,
    });
  }

  private validateBlueprintTriggers(
    triggers: BlueprintTrigger[],
  ): Array<{
    name: string;
    type: 'manual' | 'schedule' | 'webhook';
    enabled: boolean;
    config: Record<string, JsonValue>;
  }> {
    return triggers.map((trig) => {
      try {
        const parsedConfig =
          trig.type === 'schedule'
            ? scheduleConfigSchema.parse(trig.config ?? {})
            : trig.type === 'webhook'
              ? webhookConfigSchema.parse(trig.config ?? {})
              : manualConfigSchema.parse(trig.config ?? {});
        if (trig.type === 'schedule') {
          const sched = parsedConfig as { cronExpression: string; zoneId: string };
          parseCronExpression(sched.cronExpression, sched.zoneId);
        }
        return {
          name: trig.name,
          type: trig.type,
          enabled: trig.enabled ?? false,
          config: parsedConfig as Record<string, JsonValue>,
        };
      } catch (error) {
        throw new BadRequestException({
          code: 'INVALID_TRIGGER_CONFIG',
          message: `触发器「${trig.name}」配置不合法：${
            error instanceof Error ? error.message : String(error)
          }`,
          fixHint:
            '可调用 workflow.guide.get({ topic: "triggers" }) 查看 schedule（使用 zoneId）与 webhook（secret 至少 8 位）的合法示例。',
        });
      }
    });
  }

  private assertTriggersCompatibleWithSnapshot(
    triggers: Array<{
      name: string;
      type: 'manual' | 'schedule' | 'webhook';
      enabled: boolean;
      config: Record<string, JsonValue>;
    }>,
    snapshot: { canvas: unknown; business: unknown } | null,
  ): void {
    for (const trig of triggers) {
      if (trig.enabled) {
        assertTriggerCompatible(
          trig.type,
          trig.config,
          snapshot as Parameters<typeof assertTriggerCompatible>[2],
          trig.name,
        );
      }
    }
  }

  private async syncTriggersInTx(
    tx: Database,
    workflowId: string,
    desired: Array<{
      name: string;
      type: 'manual' | 'schedule' | 'webhook';
      enabled: boolean;
      config: Record<string, JsonValue>;
    }>,
  ): Promise<void> {
    const [wf] = await tx
      .select({ publishedSnapshot: workflows.publishedSnapshot })
      .from(workflows)
      .where(eq(workflows.id, workflowId))
      .limit(1);
    if (!wf) throw new NotFoundException('工作流不存在');

    const existing = await tx
      .select()
      .from(workflowTriggers)
      .where(eq(workflowTriggers.workflowId, workflowId));
    const existingByName = new Map(existing.map((t) => [t.name, t]));
    const desiredNames = new Set(desired.map((t) => t.name));

    for (const old of existing) {
      if (!desiredNames.has(old.name)) {
        await tx
          .delete(workflowTriggers)
          .where(eq(workflowTriggers.id, old.id));
      }
    }

    for (const trig of desired) {
      const match = existingByName.get(trig.name);
      const mergedConfig: Record<string, JsonValue> = { ...trig.config };
      // 仅当原触发器与新触发器同为 webhook 且未传新 secret 时才继承原密钥
      if (
        match?.type === 'webhook' &&
        trig.type === 'webhook' &&
        match.config &&
        typeof match.config === 'object' &&
        'secret' in match.config &&
        typeof match.config.secret === 'string' &&
        !('secret' in mergedConfig && mergedConfig.secret)
      ) {
        mergedConfig.secret = match.config.secret;
      }

      if (trig.enabled) {
        assertTriggerCompatible(
          trig.type,
          mergedConfig,
          wf.publishedSnapshot,
          trig.name,
        );
      }

      if (match) {
        await tx
          .update(workflowTriggers)
          .set({
            name: trig.name,
            type: trig.type,
            config: mergedConfig,
            enabled: trig.enabled,
            updatedAt: new Date(),
          })
          .where(eq(workflowTriggers.id, match.id));
      } else {
        await tx.insert(workflowTriggers).values({
          workflowId,
          name: trig.name,
          type: trig.type,
          config: mergedConfig,
          enabled: trig.enabled,
        });
      }
    }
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

  private buildRunInputAdvice(business: {
    nodes: Record<string, { kind: string; inputSchema?: SchemaField[] }>;
  }): {
    requiredFields: Array<{ name: string; label: string; type: string; hasDefault: boolean }>;
    prefilledInput: Record<string, unknown>;
  } {
    const start = Object.values(business.nodes).find((n) => n.kind === 'start');
    const schema = start?.inputSchema ?? [];
    const requiredFields: Array<{
      name: string;
      label: string;
      type: string;
      hasDefault: boolean;
    }> = [];
    const prefilledInput: Record<string, unknown> = {};

    for (const field of schema) {
      if (field.defaultValue !== undefined) {
        prefilledInput[field.name] = field.defaultValue;
      }
      if (field.required && field.defaultValue === undefined) {
        requiredFields.push({
          name: field.name,
          label: field.label ?? field.name,
          type: field.type,
          hasDefault: false,
        });
      }
    }
    return { requiredFields, prefilledInput };
  }

  private buildPostSaveNextSteps(
    workflowId: string,
    draftRevision: number,
    canPublish: boolean,
    business: {
      nodes: Record<string, { kind: string; inputSchema?: SchemaField[] }>;
    },
    triggers: Array<{ type: string }>,
  ): AxNextStep[] {
    if (!canPublish) {
      return [
        {
          action: 'workflow.blueprint.patch',
          reason: '存在校验阻断项，请按 diagnostics.errors.fixHint 增量修复',
          suggestedInput: { workflowId, expectedDraftRevision: draftRevision },
        },
      ];
    }

    const advice = this.buildRunInputAdvice(business);
    const steps: AxNextStep[] = [
      {
        action: 'workflow.run.execute',
        reason:
          advice.requiredFields.length > 0
            ? `试跑前必须先向用户询问以下无默认值必填参数：${advice.requiredFields
                .map((f) => `${f.name}（${f.label}, ${f.type}）`)
                .join('、')}；并提醒试跑会调用真实外部工具`
            : '可在发布前用草稿模式试跑验证效果（注意：试跑会调用真实外部工具，建议先向用户确认影响范围）',
        when: '用户要求测试或需要验证时',
        suggestedInput: {
          workflowId,
          mode: 'test',
          input: advice.prefilledInput,
          ...(advice.requiredFields.length > 0
            ? { requiredFieldsToAskUser: advice.requiredFields }
            : {}),
        },
      },
      {
        action: 'workflow.publish',
        reason: '发布为正式版本（默认仅在用户明确要求发布时调用）',
        when: '仅当用户明确要求立即发布上线时',
        suggestedInput: {
          workflowId,
          bump: 'patch',
          expectedDraftRevision: draftRevision,
        },
      },
    ];
    if (triggers.some((t) => t.type === 'schedule' || t.type === 'webhook')) {
      steps.push({
        action: 'user.manual_action',
        reason: '提醒用户在工作流编辑页点击「申请后台授权」，以允许定时/Webhook 离线运行',
      });
    }
    return steps;
  }
}
