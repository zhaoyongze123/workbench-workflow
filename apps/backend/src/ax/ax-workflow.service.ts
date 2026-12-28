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
  sanitizeTriggerConfigForTransfer,
  workflowBlueprintSchema,
  type BlueprintPatchOp,
  type BlueprintTrigger,
  type JsonValue,
  type SchemaField,
  type WorkflowBlueprint,
} from '@workbench-workflow/contracts';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DATABASE, type Database } from '../common/database/database.module.js';
import { workflowTriggers, workflows } from '../common/database/schema.js';
import { ExecutionProjectionService } from '../executions/execution-projection.service.js';
import { ExecutionsService } from '../executions/executions.service.js';
import {
  WORKBENCH_PORT,
  type WorkbenchPort,
  type WorkbenchUserIdentity,
} from '../integrations/workbench/workbench.port.js';
import { parseCronExpression } from '../triggers/cron-schedule.js';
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

const getWorkflowInputSchema = z
  .object({
    workflowId: z.string().uuid(),
    view: z.enum(['summary', 'blueprint', 'nodes']).default('blueprint'),
    nodeIds: z.array(z.string().min(1)).optional(),
  })
  .strict();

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
  .strict();

const inspectRunInputSchema = z
  .object({
    runId: z.string().uuid(),
  })
  .strict();

const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
const IDEMPOTENCY_MAX_ENTRIES = 500;

/**
 * 面向 Workbench Agent 的高内聚 AX 服务：
 * - 一次聚合上下文（工作流摘要 + 可用 Agent + 模板）；
 * - 渐进式披露复杂节点规范（含 patch 指南）；
 * - 声明式 Blueprint 转换、局部 Patch 布局保真、事务一致性、敏感配置脱敏保秘与自愈诊断信封。
 */
@Injectable()
export class AxWorkflowService {
  private readonly idempotencyCache = new Map<
    string,
    { expiresAt: number; value: unknown }
  >();

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly workflows: WorkflowsService,
    private readonly triggers: TriggersService,
    private readonly executions: ExecutionsService,
    private readonly projection: ExecutionProjectionService,
    @Inject(WORKBENCH_PORT) private readonly workbench: WorkbenchPort,
    @Optional() private readonly delegations?: WorkflowDelegationsService,
  ) {}

  async inspectContext(
    body: { keyword?: string } | undefined,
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
        lastProductionRunStatus: string | null;
        editorUrl: string;
      }>;
      agents: Array<{ agentCode: string; name: string; description: string }>;
      agentCatalogAvailable: boolean;
      templates: typeof AX_TEMPLATE_INDEX;
    }>
  > {
    const keyword = body?.keyword?.trim().toLowerCase() ?? '';
    const allWorkflows = await this.workflows.list(currentUser);
    const filteredWorkflows = (
      keyword
        ? allWorkflows.filter((wf) => wf.name.toLowerCase().includes(keyword))
        : allWorkflows
    )
      .slice(0, 30)
      .map((wf) => ({
        id: wf.id,
        name: wf.name,
        enabled: wf.enabled,
        publishedVersionLabel: wf.publishedVersionLabel,
        hasUnpublishedChanges: wf.hasUnpublishedChanges,
        draftRevision: wf.draftRevision,
        lastProductionRunStatus: wf.lastProductionRun?.status ?? null,
        editorUrl: `/workflows/${wf.id}`,
      }));

    let agents: Array<{ agentCode: string; name: string; description: string }> = [];
    let agentCatalogAvailable = true;
    try {
      const list = await this.workbench.listAgents({ userContext });
      agents = list.map((a) => ({
        agentCode: a.id,
        name: a.name,
        description: a.description ?? '',
      }));
    } catch {
      agentCatalogAvailable = false;
    }

    return {
      ok: true,
      summary: `当前可见 ${filteredWorkflows.length} 条工作流、${
        agentCatalogAvailable ? `${agents.length} 个可用 Agent` : 'Agent 目录暂不可用'
      }、${AX_TEMPLATE_INDEX.length} 个内置模板。`,
      data: {
        workflows: filteredWorkflows,
        agents,
        agentCatalogAvailable,
        templates: AX_TEMPLATE_INDEX,
      },
      nextSteps: [
        {
          action: 'workflow.blueprint.save',
          reason: '直接提交声明式 Blueprint 创建或更新工作流草稿（自动排版与校验）',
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

    if (input.view === 'nodes') {
      const targetIds = new Set(input.nodeIds ?? []);
      const filteredNodes =
        targetIds.size > 0
          ? blueprint.nodes.filter((n) => targetIds.has(n.id))
          : blueprint.nodes;
      const visibilityMap = computeVariableVisibility(
        detail.canvas,
        detail.business,
      );
      const visibleVariablesByNode: Record<string, string[]> = {};
      for (const node of filteredNodes) {
        visibleVariablesByNode[node.id] = (visibilityMap[node.id] ?? []).map(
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

    if (!input.dryRun && idempKey) {
      const cached = this.getCachedIdempotent<AxResponse<Record<string, unknown>>>(
        currentUser?.userId,
        'blueprint.save',
        idempKey,
      );
      if (cached) return cached;
    }

    const existing = input.workflowId
      ? await this.workflows.get(input.workflowId, currentUser)
      : null;

    if (existing) {
      if (input.expectedDraftRevision === undefined) {
        throw new BadRequestException({
          code: 'EXPECTED_DRAFT_REVISION_REQUIRED',
          message:
            '更新已有工作流必须传入 expectedDraftRevision（防止覆盖其他编辑修改）',
          fixHint: `请传入当前草稿修订号 expectedDraftRevision=${existing.draftRevision}，或改用 workflow.blueprint.patch。`,
        });
      }
      if (input.expectedDraftRevision !== existing.draftRevision) {
        throw new ConflictException({
          code: 'DRAFT_REVISION_CONFLICT',
          message: `草稿已被其他修改更新（期望修订 #${input.expectedDraftRevision}，当前实际 #${existing.draftRevision}）`,
        });
      }
    }

    const converted = blueprintToCanvasAndBusiness(input.blueprint);
    const validatedTriggers = this.validateBlueprintTriggers(
      converted.triggers,
    );
    const availableAgentCodes = await this.tryLoadAgentCodes(userContext);
    const diagnostics = buildAxDiagnostics({
      workflowId:
        input.workflowId ?? '00000000-0000-4000-8000-000000000000',
      canvas: converted.canvas,
      business: converted.business,
      availableAgentCodes,
    });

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

    const response: AxResponse<Record<string, unknown>> = {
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

    if (idempKey) {
      this.setCachedIdempotent(
        currentUser?.userId,
        'blueprint.save',
        idempKey,
        response,
      );
    }
    return response;
  }

  async patchBlueprint(
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
    headerIdempotencyKey?: string,
  ): Promise<AxResponse<Record<string, unknown>>> {
    const input = this.parseAxInput(patchBlueprintInputSchema, body, 'patch');
    const idempKey = input.idempotencyKey ?? headerIdempotencyKey?.trim();

    if (!input.dryRun && idempKey) {
      const cached = this.getCachedIdempotent<AxResponse<Record<string, unknown>>>(
        currentUser?.userId,
        'blueprint.patch',
        idempKey,
      );
      if (cached) return cached;
    }

    const detail = await this.workflows.get(input.workflowId, currentUser);
    if (
      input.expectedDraftRevision !== undefined &&
      input.expectedDraftRevision !== detail.draftRevision
    ) {
      throw new ConflictException({
        code: 'DRAFT_REVISION_CONFLICT',
        message: `草稿已被其他修改更新（期望修订 #${input.expectedDraftRevision}，当前实际 #${detail.draftRevision}）`,
      });
    }

    const currentTriggers = await this.triggers.listForWorkflow(
      input.workflowId,
      currentUser,
    );

    const currentBlueprint = canvasAndBusinessToBlueprint({
      name: detail.name,
      canvas: detail.canvas,
      business: detail.business,
      triggers: currentTriggers.map((t) => ({
        name: t.name,
        type: t.type,
        enabled: t.enabled,
        config: sanitizeTriggerConfigForTransfer(t.config),
      })),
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
      existingCanvas: detail.canvas,
      preserveLayout: !input.relayout,
    });
    const validatedTriggers = this.validateBlueprintTriggers(
      converted.triggers,
    );
    const availableAgentCodes = await this.tryLoadAgentCodes(userContext);
    const diagnostics = buildAxDiagnostics({
      workflowId: detail.id,
      canvas: converted.canvas,
      business: converted.business,
      availableAgentCodes,
    });

    if (input.dryRun) {
      return {
        ok: diagnostics.canPublish,
        summary: diagnostics.canPublish
          ? `补丁预检通过，应用后共 ${converted.canvas.nodes.length} 个节点。`
          : `补丁预检发现 ${diagnostics.errorCount} 个阻塞项，请按 diagnostics.errors.fixHint 调整。`,
        data: {
          dryRun: true,
          workflowId: detail.id,
          appliedOps: input.operations.length,
        },
        diagnostics,
      };
    }

    const hasTriggerOps = input.operations.some(
      (op) => op.op === 'upsert_trigger' || op.op === 'remove_trigger',
    );
    const expectedRev = input.expectedDraftRevision ?? detail.draftRevision;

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
            eq(workflows.id, detail.id),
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
        await this.syncTriggersInTx(tx, detail.id, validatedTriggers);
      }
      return updatedRow.draftRevision;
    });

    const response: AxResponse<Record<string, unknown>> = {
      ok: true,
      summary: `已应用 ${input.operations.length} 项增量修改${
        input.relayout ? '并重新排版' : '（已保留原有画布坐标）'
      }（草稿修订 #${draftRevision}，${diagnostics.canPublish ? '校验通过' : `存在 ${diagnostics.errorCount} 个待修复项`}）。`,
      data: {
        workflowId: detail.id,
        name: converted.name,
        draftRevision,
        editorUrl: `/workflows/${detail.id}`,
        nodeCount: converted.canvas.nodes.length,
        edgeCount: converted.canvas.edges.length,
      },
      diagnostics,
      nextSteps: this.buildPostSaveNextSteps(
        detail.id,
        draftRevision,
        diagnostics.canPublish,
        converted.business,
        validatedTriggers,
      ),
    };

    if (idempKey) {
      this.setCachedIdempotent(
        currentUser?.userId,
        'blueprint.patch',
        idempKey,
        response,
      );
    }
    return response;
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
    if (idempKey) {
      const cached = this.getCachedIdempotent<AxResponse<Record<string, unknown>>>(
        currentUser?.userId,
        'publish',
        idempKey,
      );
      if (cached) return cached;
    }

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
    const startAdvice = this.buildRunInputAdvice(detail.business);
    const nextSteps: AxNextStep[] = [
      {
        action: 'workflow.run.execute',
        reason: startAdvice.requiredFields.length
          ? `可按正式版运行验证；需提供必填输入：${startAdvice.requiredFields.join(', ')}（注意：运行会触发真实外部工具操作）`
          : '可按正式版运行一次以验证全链路效果（注意：运行会触发真实外部工具操作）',
        when: '用户希望立即验证时',
        suggestedInput: {
          workflowId: detail.id,
          mode: 'production',
          expectedVersion: published.version,
          input: startAdvice.sampleInput,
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

    const response: AxResponse<Record<string, unknown>> = {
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

    if (idempKey) {
      this.setCachedIdempotent(
        currentUser?.userId,
        'publish',
        idempKey,
        response,
      );
    }
    return response;
  }

  async executeRun(
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
    headerIdempotencyKey?: string,
  ): Promise<AxResponse<Record<string, unknown>>> {
    const input = this.parseAxInput(executeRunInputSchema, body, 'overview');
    const idempKey = input.idempotencyKey ?? headerIdempotencyKey?.trim();
    if (idempKey) {
      const cached = this.getCachedIdempotent<AxResponse<Record<string, unknown>>>(
        currentUser?.userId,
        'run.execute',
        idempKey,
      );
      if (cached) return cached;
    }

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

    const response: AxResponse<Record<string, unknown>> = {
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
          reason: '轮询或查看本次运行的节点执行明细、输出与异常诊断',
          suggestedInput: { runId: run.runId },
        },
      ],
    };

    if (idempKey) {
      this.setCachedIdempotent(
        currentUser?.userId,
        'run.execute',
        idempKey,
        response,
      );
    }
    return response;
  }

  async inspectRun(
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<AxResponse<Record<string, unknown>>> {
    const input = this.parseAxInput(inspectRunInputSchema, body, 'overview');
    const run = await this.projection.getRun(input.runId, currentUser);

    const tasks = run.tasks.map((t) => ({
      nodeId: t.referenceTaskName,
      taskType: t.taskType,
      status: t.status,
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
      tasks,
    });

    return {
      ok: !['FAILED', 'TIMED_OUT'].includes(run.status),
      summary: `运行 ${run.runId} 当前状态为 ${run.status}（共 ${tasks.length} 个步骤）。`,
      data: {
        runId: run.runId,
        workflowId: run.workflowId,
        workflowName: run.workflowName,
        kind: run.kind,
        status: run.status,
        output: run.output,
        reasonForIncompletion: run.reasonForIncompletion,
        pendingIntervention: run.pendingIntervention ?? null,
        tasks,
        executionUrl: `/executions?runId=${run.runId}`,
      },
      nextSteps,
    };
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
      // 保留既有 Webhook 密钥：若新配置未显式传 secret 且原触发器有 secret，自动继承
      const mergedConfig: Record<string, JsonValue> = { ...trig.config };
      if (
        trig.type === 'webhook' &&
        match?.config &&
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
  }): { requiredFields: string[]; sampleInput: Record<string, unknown> } {
    const start = Object.values(business.nodes).find((n) => n.kind === 'start');
    const schema = start?.inputSchema ?? [];
    const requiredFields: string[] = [];
    const sampleInput: Record<string, unknown> = {};

    for (const field of schema) {
      if (field.required) {
        requiredFields.push(field.name);
        sampleInput[field.name] =
          field.defaultValue !== undefined
            ? field.defaultValue
            : field.type === 'number'
              ? 0
              : field.type === 'boolean'
                ? true
                : field.type === 'array'
                  ? []
                  : field.type === 'object'
                    ? {}
                    : `<请向用户询问:${field.label ?? field.name}>`;
      }
    }
    return { requiredFields, sampleInput };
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
            ? `试跑前需先向用户收集必填输入（${advice.requiredFields.join(', ')}），并提示试跑会调用真实外部工具`
            : '可在发布前用草稿模式试跑验证效果（注意：试跑会调用真实外部工具，建议先向用户确认影响范围）',
        when: '用户要求测试或需要验证时',
        suggestedInput: {
          workflowId,
          mode: 'test',
          input: advice.sampleInput,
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

  private getCachedIdempotent<T>(
    userId: string | undefined,
    action: string,
    key: string,
  ): T | null {
    const cacheKey = `${userId ?? 'anon'}:${action}:${key}`;
    const entry = this.idempotencyCache.get(cacheKey);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.idempotencyCache.delete(cacheKey);
      return null;
    }
    return entry.value as T;
  }

  private setCachedIdempotent(
    userId: string | undefined,
    action: string,
    key: string,
    value: unknown,
  ): void {
    const cacheKey = `${userId ?? 'anon'}:${action}:${key}`;
    if (this.idempotencyCache.size >= IDEMPOTENCY_MAX_ENTRIES) {
      const oldest = this.idempotencyCache.keys().next().value;
      if (oldest !== undefined) this.idempotencyCache.delete(oldest);
    }
    this.idempotencyCache.set(cacheKey, {
      expiresAt: Date.now() + IDEMPOTENCY_TTL_MS,
      value,
    });
  }
}
