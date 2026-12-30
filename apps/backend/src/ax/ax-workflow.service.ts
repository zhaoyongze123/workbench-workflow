import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import type { GatewayUserContext } from '@basilos-ai/workbench-sdk';
import {
  applyBlueprintPatch,
  blueprintPatchOpSchema,
  blueprintToCanvasAndBusiness,
  canvasAndBusinessToBlueprint,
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
import { z } from 'zod';
import { DATABASE, type Database } from '../common/database/database.module.js';
import { ExecutionsService } from '../executions/executions.service.js';
import {
  WORKBENCH_PORT,
  type WorkbenchPort,
  type WorkbenchUserIdentity,
} from '../integrations/workbench/workbench.port.js';
import { parseCronExpression } from '../triggers/cron-schedule.js';
import {
  TriggersService,
  computeTriggersFingerprint,
  type TriggerView,
} from '../triggers/triggers.service.js';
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
  type AxNextStep,
  type AxResponse,
} from './ax-envelope.js';
import { AxIdempotencyService } from './ax-idempotency.service.js';
import {
  AxQueryService,
  getWorkflowInputSchema,
  inspectContextInputSchema,
  inspectRunInputSchema,
  listRunsInputSchema,
} from './ax-query.service.js';

const saveBlueprintInputSchema = z
  .object({
    workflowId: z.string().uuid().optional(),
    expectedDraftRevision: z.number().int().nonnegative().optional(),
    dryRun: z.boolean().optional(),
    applyLiveTriggerChanges: z.boolean().default(false),
    expectedTriggersFingerprint: z
      .string()
      .regex(/^[0-9a-f]{64}$/i)
      .optional(),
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
    applyLiveTriggerChanges: z.boolean().default(false),
    expectedTriggersFingerprint: z
      .string()
      .regex(/^[0-9a-f]{64}$/i)
      .optional(),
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
        message:
          '正式运行（mode="production"）不支持指定 testNodeId，单步试跑请使用 mode="test"',
      });
    }
  });

type ValidatedTrigger = {
  name: string;
  type: 'manual' | 'schedule' | 'webhook' | 'event';
  enabled: boolean;
  config: Record<string, JsonValue>;
};

/**
 * 面向 Workbench Agent 的 AX 编排服务：
 * - 聚焦蓝图创建/Patch、线上触发器变更确认边界、发布与执行入口；
 * - 只读查询/就绪检查/产物投影委托给 AxQueryService；
 * - 请求级幂等与未知状态对账委托给 AxIdempotencyService；
 * - 事务写库复用 WorkflowsService.saveDraftInTx 与 TriggersService.syncWorkflowTriggersInTx。
 */
@Injectable()
export class AxWorkflowService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly workflows: WorkflowsService,
    private readonly triggers: TriggersService,
    private readonly executions: ExecutionsService,
    private readonly query: AxQueryService,
    private readonly idempotency: AxIdempotencyService,
    @Inject(WORKBENCH_PORT) private readonly workbench: WorkbenchPort,
    @Optional() private readonly delegations?: WorkflowDelegationsService,
  ) {}

  inspectContext(
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
  ) {
    const input = this.parseAxInput(inspectContextInputSchema, body, 'overview');
    return this.query.inspectContext(input, currentUser, userContext);
  }

  getGuide(body: { topic?: string } | undefined) {
    return this.query.getGuide(body);
  }

  getWorkflow(
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
  ) {
    const input = this.parseAxInput(getWorkflowInputSchema, body, 'overview');
    return this.query.getWorkflow(input, currentUser, userContext);
  }

  listRuns(body: unknown, currentUser?: WorkbenchUserIdentity) {
    const input = this.parseAxInput(listRunsInputSchema, body, 'overview');
    return this.query.listRuns(input, currentUser);
  }

  inspectRun(
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
    userContext?: GatewayUserContext | null,
  ) {
    const input = this.parseAxInput(inspectRunInputSchema, body, 'overview');
    return this.query.inspectRun(input, currentUser, userContext);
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
      const currentTriggersFingerprint = input.workflowId
        ? computeTriggersFingerprint(previousTriggers)
        : undefined;
      const liveTriggerChanges =
        existingRow && input.blueprint.triggers !== undefined
          ? this.detectLiveTriggerImpact(
              existingRow.publishedVersion,
              previousTriggers,
              validatedTriggers,
            )
          : [];

      if (liveTriggerChanges.length > 0) {
        diagnostics.warnings.push({
          severity: 'warning',
          code: 'LIVE_TRIGGER_CHANGE_IMMEDIATE',
          message: `检测到对已生效线上触发器的修改（${liveTriggerChanges.join('；')}），触发器为实时配置，保存后将立即影响线上调度`,
          fixHint:
            '请先向用户确认是否立即修改线上触发器；确认后传入 applyLiveTriggerChanges=true 保存，或移除 triggers 字段仅保存草稿。',
        });
        diagnostics.warningCount = diagnostics.warnings.length;
      }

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
            ? `蓝图「${converted.name}」预检通过（${converted.canvas.nodes.length} 个节点）${
                liveTriggerChanges.length > 0
                  ? '，注意：包含将立即影响线上调度的触发器变更'
                  : '，可直接落库保存'
              }。`
            : `蓝图「${converted.name}」预检发现 ${diagnostics.errorCount} 个问题，请按 diagnostics.errors.fixHint 修复后保存。`,
          data: {
            dryRun: true,
            name: converted.name,
            nodeCount: converted.canvas.nodes.length,
            edgeCount: converted.canvas.edges.length,
            changesFromPreviousDraft,
            ...(changesFromPublished ? { changesFromPublished } : {}),
            liveTriggerImpact: {
              willAffectLiveSchedule: liveTriggerChanges.length > 0,
              requiresConfirmation: liveTriggerChanges.length > 0,
              ...(currentTriggersFingerprint
                ? { triggersFingerprint: currentTriggersFingerprint }
                : {}),
              changes: liveTriggerChanges,
            },
          },
          diagnostics,
        };
      }

      if (
        liveTriggerChanges.length > 0 &&
        (!input.applyLiveTriggerChanges || !input.expectedTriggersFingerprint)
      ) {
        return {
          ok: false,
          summary:
            '检测到对已生效线上触发器的变更（保存后将立即影响线上调度），请先向用户确认后传入 applyLiveTriggerChanges=true 与 expectedTriggersFingerprint，或移除触发器改动仅保存草稿。',
          data: {
            workflowId: existingRow!.id,
            requiresLiveTriggerConfirmation: true,
            triggersFingerprint: currentTriggersFingerprint,
            liveTriggerChanges,
          },
          diagnostics,
          nextSteps: [
            {
              action: 'workflow.blueprint.save',
              reason:
                '向用户确认需要立即生效线上触发器变更后，传入 applyLiveTriggerChanges=true 与 expectedTriggersFingerprint 重新提交',
              when: '用户明确确认修改线上触发器时',
              suggestedInput: {
                workflowId: existingRow!.id,
                expectedDraftRevision: existingRow!.draftRevision,
                applyLiveTriggerChanges: true,
                expectedTriggersFingerprint: currentTriggersFingerprint,
              },
            },
          ],
        };
      }

      if (
        liveTriggerChanges.length > 0 &&
        input.applyLiveTriggerChanges &&
        input.expectedTriggersFingerprint !== currentTriggersFingerprint
      ) {
        throw new ConflictException({
          code: 'TRIGGER_CONFLICT',
          message:
            '等待确认期间线上触发器已被其他操作修改，请重新查看最新触发器并向用户再次确认后再提交',
        });
      }

      const result = await this.db.transaction(async (tx) => {
        const saved = await this.workflows.saveDraftInTx(tx, {
          workflowId: input.workflowId,
          expectedDraftRevision: input.expectedDraftRevision,
          name: converted.name,
          ownerUserId: currentUser?.userId ?? null,
          canvas: converted.canvas,
          business: converted.business,
        });

        if (input.blueprint.triggers !== undefined) {
          await this.triggers.syncWorkflowTriggersInTx(
            tx,
            saved.workflowId,
            validatedTriggers,
            {
              ...(currentTriggersFingerprint
                ? {
                    expectedFingerprint:
                      input.expectedTriggersFingerprint ??
                      currentTriggersFingerprint,
                  }
                : {}),
              applyLiveTriggerChanges: input.applyLiveTriggerChanges,
            },
          );
        }

        return saved;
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
      return this.idempotency.run({
        ownerUserId: currentUser?.userId,
        action: 'blueprint.save',
        idempotencyKey: idempKey,
        requestPayload: {
          workflowId: input.workflowId ?? null,
          expectedDraftRevision: input.expectedDraftRevision ?? null,
          applyLiveTriggerChanges: input.applyLiveTriggerChanges,
          expectedTriggersFingerprint: input.expectedTriggersFingerprint ?? null,
          blueprint: input.blueprint,
        },
        handler: executeSave,
      });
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

      const currentTriggersFingerprint =
        computeTriggersFingerprint(currentTriggers);
      const liveTriggerChanges = hasTriggerOps
        ? this.detectLiveTriggerImpact(
            existingRow.publishedVersion,
            currentTriggers,
            validatedTriggers,
          )
        : [];

      if (liveTriggerChanges.length > 0) {
        diagnostics.warnings.push({
          severity: 'warning',
          code: 'LIVE_TRIGGER_CHANGE_IMMEDIATE',
          message: `检测到对已生效线上触发器的修改（${liveTriggerChanges.join('；')}），触发器为实时配置，保存后将立即影响线上调度`,
          fixHint:
            '请先向用户确认是否立即修改线上触发器；确认后传入 applyLiveTriggerChanges=true，或移除触发器操作仅保存草稿。',
        });
        diagnostics.warningCount = diagnostics.warnings.length;
      }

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
            ? `补丁预检通过，应用后共 ${converted.canvas.nodes.length} 个节点${
                liveTriggerChanges.length > 0
                  ? '（注意：包含将立即影响线上调度的触发器变更）'
                  : ''
              }。`
            : `补丁预检发现 ${diagnostics.errorCount} 个阻塞项，请按 diagnostics.errors.fixHint 调整。`,
          data: {
            dryRun: true,
            workflowId: existingRow.id,
            appliedOps: input.operations.length,
            changesFromPreviousDraft,
            changesFromPublished,
            liveTriggerImpact: {
              willAffectLiveSchedule: liveTriggerChanges.length > 0,
              requiresConfirmation: liveTriggerChanges.length > 0,
              triggersFingerprint: currentTriggersFingerprint,
              changes: liveTriggerChanges,
            },
          },
          diagnostics,
        };
      }

      if (
        liveTriggerChanges.length > 0 &&
        (!input.applyLiveTriggerChanges || !input.expectedTriggersFingerprint)
      ) {
        return {
          ok: false,
          summary:
            '检测到对已生效线上触发器的变更（保存后将立即影响线上调度），请先向用户确认后传入 applyLiveTriggerChanges=true 与 expectedTriggersFingerprint，或移除触发器操作仅保存草稿。',
          data: {
            workflowId: existingRow.id,
            requiresLiveTriggerConfirmation: true,
            triggersFingerprint: currentTriggersFingerprint,
            liveTriggerChanges,
          },
          diagnostics,
          nextSteps: [
            {
              action: 'workflow.blueprint.patch',
              reason:
                '向用户确认需要立即生效线上触发器变更后，传入 applyLiveTriggerChanges=true 与 expectedTriggersFingerprint 重新提交',
              when: '用户明确确认修改线上触发器时',
              suggestedInput: {
                workflowId: existingRow.id,
                expectedDraftRevision: existingRow.draftRevision,
                applyLiveTriggerChanges: true,
                expectedTriggersFingerprint: currentTriggersFingerprint,
              },
            },
          ],
        };
      }

      if (
        liveTriggerChanges.length > 0 &&
        input.applyLiveTriggerChanges &&
        input.expectedTriggersFingerprint !== currentTriggersFingerprint
      ) {
        throw new ConflictException({
          code: 'TRIGGER_CONFLICT',
          message:
            '等待确认期间线上触发器已被其他操作修改，请重新查看最新触发器并向用户再次确认后再提交',
        });
      }

      const expectedRev =
        input.expectedDraftRevision ?? existingRow.draftRevision;

      const saved = await this.db.transaction(async (tx) => {
        const draft = await this.workflows.saveDraftInTx(tx, {
          workflowId: existingRow.id,
          expectedDraftRevision: expectedRev,
          name: converted.name,
          canvas: converted.canvas,
          business: converted.business,
        });
        if (hasTriggerOps) {
          await this.triggers.syncWorkflowTriggersInTx(
            tx,
            existingRow.id,
            validatedTriggers,
            {
              expectedFingerprint:
                input.expectedTriggersFingerprint ?? currentTriggersFingerprint,
              applyLiveTriggerChanges: input.applyLiveTriggerChanges,
            },
          );
        }
        return draft;
      });

      return {
        ok: true,
        summary: `已应用 ${input.operations.length} 项增量修改${
          input.relayout ? '并重新排版' : '（已保留原有画布坐标）'
        }（草稿修订 #${saved.draftRevision}，${diagnostics.canPublish ? '校验通过' : `存在 ${diagnostics.errorCount} 个待修复项`}）。`,
        data: {
          workflowId: existingRow.id,
          name: converted.name,
          draftRevision: saved.draftRevision,
          editorUrl: `/workflows/${existingRow.id}`,
          nodeCount: converted.canvas.nodes.length,
          edgeCount: converted.canvas.edges.length,
          changesFromPreviousDraft,
          changesFromPublished,
        },
        diagnostics,
        nextSteps: this.buildPostSaveNextSteps(
          existingRow.id,
          saved.draftRevision,
          diagnostics.canPublish,
          converted.business,
          validatedTriggers,
        ),
      };
    };

    if (!input.dryRun && idempKey) {
      return this.idempotency.run({
        ownerUserId: currentUser?.userId,
        action: 'blueprint.patch',
        idempotencyKey: idempKey,
        requestPayload: {
          workflowId: input.workflowId,
          expectedDraftRevision: input.expectedDraftRevision ?? null,
          relayout: input.relayout ?? false,
          applyLiveTriggerChanges: input.applyLiveTriggerChanges,
          expectedTriggersFingerprint: input.expectedTriggersFingerprint ?? null,
          operations: input.operations,
        },
        handler: executePatch,
      });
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
          message:
            '该工作流配置了定时或 Webhook 触发器，但尚未完成后台离线委托授权',
          fixHint:
            '请引导用户打开工作流编辑页，在右侧属性面板点击「申请后台授权」确认一次。',
        });
        nextSteps.unshift({
          action: 'user.manual_action',
          reason:
            '提示用户在编辑器页面点击「申请后台授权」，否则定时/Webhook 后台运行会被拒绝',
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
      return this.idempotency.run({
        ownerUserId: currentUser?.userId,
        action: 'publish',
        idempotencyKey: idempKey,
        requestPayload: {
          workflowId: input.workflowId,
          bump: input.bump ?? input.versionType ?? 'patch',
          expectedDraftRevision: input.expectedDraftRevision ?? null,
        },
        handler: executePublish,
      });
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
      return this.idempotency.run({
        ownerUserId: currentUser?.userId,
        action: 'run.execute',
        idempotencyKey: idempKey,
        requestPayload: {
          workflowId: input.workflowId,
          mode: input.mode,
          expectedVersion: input.expectedVersion ?? null,
          testNodeId: input.testNodeId ?? null,
          input: input.input,
        },
        handler: doExecute,
      });
    }
    return doExecute();
  }

  private detectLiveTriggerImpact(
    publishedVersion: number | null,
    previousTriggers: TriggerView[],
    desiredTriggers: ValidatedTrigger[],
  ): string[] {
    if (publishedVersion === null) return [];

    const prevByName = new Map(previousTriggers.map((t) => [t.name, t]));
    const desiredNames = new Set(desiredTriggers.map((t) => t.name));
    const liveChanges: string[] = [];

    for (const old of previousTriggers) {
      if (!desiredNames.has(old.name) && old.enabled) {
        liveChanges.push(`删除已启用的线上触发器「${old.name}」`);
      }
    }

    for (const next of desiredTriggers) {
      const prev = prevByName.get(next.name);
      if (!prev) {
        if (next.enabled) {
          liveChanges.push(`新增并立即启用触发器「${next.name}」（${next.type}）`);
        }
        continue;
      }

      const effectiveConfig: Record<string, JsonValue> = { ...next.config };
      if (
        prev.type === 'webhook' &&
        next.type === 'webhook' &&
        prev.config &&
        typeof prev.config === 'object' &&
        'secret' in prev.config &&
        typeof prev.config.secret === 'string' &&
        !('secret' in effectiveConfig && effectiveConfig.secret)
      ) {
        effectiveConfig.secret = prev.config.secret;
      }

      const configChanged =
        stableSerialize(prev.config) !== stableSerialize(effectiveConfig);
      const typeChanged = prev.type !== next.type;

      if (prev.enabled && !next.enabled) {
        liveChanges.push(`停用线上触发器「${next.name}」`);
      } else if (!prev.enabled && next.enabled) {
        liveChanges.push(`启用线上触发器「${next.name}」`);
      } else if (prev.enabled && next.enabled && (typeChanged || configChanged)) {
        liveChanges.push(
          `修改已启用线上触发器「${next.name}」的${
            typeChanged && configChanged
              ? '类型与配置'
              : typeChanged
                ? '类型'
                : '配置'
          }`,
        );
      }
    }

    return liveChanges;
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
  ): ValidatedTrigger[] {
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
    triggers: ValidatedTrigger[],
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
    requiredFields: Array<{
      name: string;
      label: string;
      type: string;
      hasDefault: boolean;
    }>;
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
