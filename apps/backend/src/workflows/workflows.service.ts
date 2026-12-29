import { isDeepStrictEqual } from 'node:util';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  CompileValidationError,
  UnsupportedCompileFeatureError,
  buildWorkflowExportDocument,
  businessConfigSchema,
  collectReferencedAgentCodes,
  compileWorkflowDraft,
  editorCanvasDocumentSchema,
  parseWorkflowImportPayload,
  sanitizeTriggerConfigForTransfer,
  toConductorWorkflowName,
  type ConductorTaskDef,
  type ConductorWorkflowDef,
  type EditorCanvasDocument,
  type WorkbenchBusinessConfig,
  type WorkflowExportDocument,
  type WorkflowImportWarning,
  type SchemaField,
} from '@workbench-workflow/contracts';
import { DATABASE, type Database } from '../common/database/database.module.js';
import {
  triggerRecords,
  workflowCapabilities,
  workflowRunSessions,
  workflowRuns,
  workflowTriggers,
  workflowVersions,
  workflows,
  type PublishedWorkflowSnapshot,
  type TriggerType,
  type WorkflowConcurrencyPolicy,
} from '../common/database/schema.js';
import {
  ConductorAdapter,
  ConductorRequestError,
} from '../integrations/conductor/conductor.adapter.js';
import {
  UnsupportedCapabilityError,
  WORKBENCH_PORT,
  type WorkbenchPort,
  type WorkbenchUserIdentity,
} from '../integrations/workbench/workbench.port.js';
import {
  validateWorkflowDraft,
  type WorkflowValidationResult,
} from './workflow-validation.js';
import { assertTriggerCompatible } from './trigger-compatibility.js';
import {
  refreshStatuses,
  terminalStatuses,
} from '../executions/execution-status.js';

const workflowIdSchema = z.string().uuid();

const createWorkflowSchema = z
  .object({
    name: z.string().min(1).max(200),
    canvas: editorCanvasDocumentSchema,
    business: businessConfigSchema,
  })
  .strict();

const saveDraftSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    canvas: editorCanvasDocumentSchema,
    business: businessConfigSchema,
    expectedDraftRevision: z.number().int().positive(),
  })
  .strict();

export const SEMVER_PATTERN = /^\d+\.\d+\.\d+$/;

export function formatSemverLabel(
  version: number,
  versionLabel?: string | null,
): string {
  const trimmed = versionLabel?.trim();
  if (trimmed && SEMVER_PATTERN.test(trimmed)) return trimmed;
  return `1.0.${Math.max(0, version - 1)}`;
}

export function bumpSemver(
  baseLabel: string | null | undefined,
  bump: 'patch' | 'minor' | 'major' = 'patch',
): string {
  if (!baseLabel || !SEMVER_PATTERN.test(baseLabel.trim())) {
    return '1.0.0';
  }
  const [major, minor, patch] = baseLabel.trim().split('.').map(Number);
  if (bump === 'major') return `${major + 1}.0.0`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

const publishOptionsSchema = z
  .object({
    expectedDraftRevision: z.number().int().positive().optional(),
    versionLabel: z
      .string()
      .trim()
      .regex(SEMVER_PATTERN, '发布版本号必须为 3 位数字格式（如 1.0.0）')
      .optional(),
    bump: z.enum(['patch', 'minor', 'major']).optional(),
    releaseNotes: z.string().trim().max(500).optional(),
  })
  .strict();

export interface WorkflowDraftView {
  id: string;
  name: string;
  canvas: EditorCanvasDocument;
  business: WorkbenchBusinessConfig;
  draftRevision: number;
  publishedVersion: number | null;
  publishedVersionLabel: string | null;
  hasUnpublishedChanges: boolean;
  publishedInputSchema: SchemaField[] | null;
  publishedDefinition: ConductorWorkflowDef | null;
  publishedSnapshot: Pick<
    PublishedWorkflowSnapshot,
    'canvas' | 'business'
  > | null;
  enabled: boolean;
  concurrencyPolicy: WorkflowConcurrencyPolicy;
  updatedAt: Date;
}

const updateSettingsSchema = z
  .object({
    enabled: z.boolean().optional(),
    concurrencyPolicy: z.enum(['allow', 'reject']).optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.enabled !== undefined || value.concurrencyPolicy !== undefined,
    { message: '至少提供 enabled 或 concurrencyPolicy' },
  );

export interface PublishResult {
  version: number;
  versionLabel: string;
  workflowDef: ConductorWorkflowDef;
  taskDef: ConductorTaskDef;
  publishedInputSchema: SchemaField[] | null;
  hasUnpublishedChanges: boolean;
  publishedSnapshot: NonNullable<WorkflowDraftView['publishedSnapshot']>;
}

export interface WorkflowVersionView {
  version: number;
  versionLabel: string;
  releaseNotes: string | null;
  workflowDef: ConductorWorkflowDef;
  createdAt: Date;
  isCurrent: boolean;
}

const validateDraftSchema = z
  .object({
    canvas: editorCanvasDocumentSchema,
    business: businessConfigSchema,
  })
  .strict();

export interface WorkflowImportResult {
  workflow: WorkflowDraftView;
  triggers: Array<{
    id: string;
    name: string;
    type: TriggerType;
    enabled: boolean;
  }>;
  warnings: WorkflowImportWarning[];
  validation: WorkflowValidationResult;
}

@Injectable()
export class WorkflowsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly conductor: ConductorAdapter,
    @Optional()
    @Inject(WORKBENCH_PORT)
    private readonly workbench?: WorkbenchPort,
  ) {}

  async list(currentUser?: WorkbenchUserIdentity): Promise<
    Array<{
      id: string;
      name: string;
      draftRevision: number;
      publishedVersion: number | null;
      publishedVersionLabel: string | null;
      hasUnpublishedChanges: boolean;
      enabled: boolean;
      concurrencyPolicy: WorkflowConcurrencyPolicy;
      updatedAt: Date;
      lastProductionRun: {
        runId: string;
        status: string | null;
        createdAt: Date;
      } | null;
    }>
  > {
    const latestProductionRun = this.db
      .select({
        runId: workflowRuns.id,
        status: workflowRuns.engineStatus,
        createdAt: workflowRuns.createdAt,
      })
      .from(workflowRuns)
      .where(
        and(
          eq(workflowRuns.workflowId, workflows.id),
          eq(workflowRuns.kind, 'production'),
        ),
      )
      .orderBy(desc(workflowRuns.createdAt), desc(workflowRuns.id))
      .limit(1)
      .as('latest_production_run');
    const baseQuery = this.db
      .select({
        id: workflows.id,
        name: workflows.name,
        draftRevision: workflows.draftRevision,
        publishedVersion: workflows.publishedVersion,
        publishedVersionLabel: workflows.publishedVersionLabel,
        hasUnpublishedChanges: sql<boolean>`case
          when ${workflows.publishedVersion} is null then false
          when ${workflows.publishedSnapshot} is null then ${workflows.draftRevision} > coalesce(${workflows.publishedDraftRevision}, 0)
          else ${workflows.canvas} is distinct from (${workflows.publishedSnapshot} -> 'canvas')
            or ${workflows.businessConfig} is distinct from (${workflows.publishedSnapshot} -> 'business')
        end`,
        enabled: workflows.enabled,
        concurrencyPolicy: workflows.concurrencyPolicy,
        updatedAt: workflows.updatedAt,
        lastProductionRunId: latestProductionRun.runId,
        lastProductionRunStatus: latestProductionRun.status,
        lastProductionRunAt: latestProductionRun.createdAt,
      })
      .from(workflows)
      .leftJoinLateral(latestProductionRun, sql`true`);
    const rows = currentUser
      ? await baseQuery
          .where(eq(workflows.ownerUserId, currentUser.userId))
          .orderBy(desc(workflows.updatedAt))
      : await baseQuery.orderBy(desc(workflows.updatedAt));
    const latestRunIds = rows.flatMap((row) =>
      row.lastProductionRunId &&
      !terminalStatuses.includes(row.lastProductionRunStatus ?? '')
        ? [row.lastProductionRunId]
        : [],
    );
    if (latestRunIds.length > 0) {
      await refreshStatuses(
        this.db,
        this.conductor,
        and(
          inArray(workflowRuns.id, latestRunIds),
          eq(workflowRuns.kind, 'production'),
          currentUser
            ? eq(workflows.ownerUserId, currentUser.userId)
            : undefined,
        ),
      );
    }
    const refreshedStatuses = latestRunIds.length
      ? new Map(
          (
            await this.db
              .select({
                id: workflowRuns.id,
                status: workflowRuns.engineStatus,
              })
              .from(workflowRuns)
              .where(inArray(workflowRuns.id, latestRunIds))
          ).map((run) => [run.id, run.status]),
        )
      : new Map<string, string | null>();
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      draftRevision: row.draftRevision,
      publishedVersion: row.publishedVersion,
      publishedVersionLabel:
        row.publishedVersion !== null
          ? formatSemverLabel(row.publishedVersion, row.publishedVersionLabel)
          : null,
      hasUnpublishedChanges: row.hasUnpublishedChanges,
      enabled: row.enabled,
      concurrencyPolicy: row.concurrencyPolicy,
      updatedAt: row.updatedAt,
      lastProductionRun: row.lastProductionRunId
        ? {
            runId: row.lastProductionRunId,
            status:
              refreshedStatuses.get(row.lastProductionRunId) ??
              row.lastProductionRunStatus,
            createdAt: row.lastProductionRunAt!,
          }
        : null,
    }));
  }

  async create(
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<WorkflowDraftView> {
    const parsed = createWorkflowSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_DRAFT',
        message: '工作流画布或业务配置不合法',
        issues: parsed.error.issues.map(
          (issue) => `${issue.path.join('.')}: ${issue.message}`,
        ),
      });
    }
    const [row] = await this.db
      .insert(workflows)
      .values({
        name: parsed.data.name,
        ownerUserId: currentUser?.userId ?? null,
        canvas: parsed.data.canvas,
        businessConfig: parsed.data.business,
      })
      .returning();
    return this.toView(row);
  }

  async get(
    workflowId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<WorkflowDraftView> {
    const row = await this.requireRow(workflowId, currentUser);
    return this.toView(row);
  }

  async listTestInputHistory(
    workflowId: string,
    currentUser?: WorkbenchUserIdentity,
  ) {
    const row = await this.requireRow(workflowId, currentUser);
    return this.db
      .select({
        runId: workflowRuns.id,
        kind: workflowRuns.kind,
        input: workflowRuns.input,
        businessIdentifier: workflowRuns.businessIdentifier,
        createdAt: workflowRuns.createdAt,
      })
      .from(workflowRuns)
      .where(eq(workflowRuns.workflowId, row.id))
      .orderBy(desc(workflowRuns.createdAt))
      .limit(25);
  }

  /**
   * 导出工作流定义 JSON：
   * - 草稿与已发布工作流均可直接导出当前流程定义；
   * - 自动剥离凭证、密钥、授权信息、运行记录与历史产物。
   */
  async exportDefinition(
    workflowId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<WorkflowExportDocument> {
    const row = await this.requireRow(workflowId, currentUser);
    const triggers = await this.db
      .select()
      .from(workflowTriggers)
      .where(eq(workflowTriggers.workflowId, row.id));
    return buildWorkflowExportDocument({
      name: row.name,
      canvas: row.canvas,
      business: row.businessConfig,
      triggers: triggers.map((trigger) => ({
        name: trigger.name,
        type: trigger.type,
        config: trigger.config,
      })),
    });
  }

  /**
   * 导入工作流定义 JSON：
   * - 始终创建独立的新工作流草稿，不覆盖已有工作流；
   * - 校验结构与 Agent 资源引用，并返回非阻断告警；
   * - 触发器配置自动脱敏并默认停用。
   */
  async importDefinition(
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<WorkflowImportResult> {
    const parsed = parseWorkflowImportPayload(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_WORKFLOW_IMPORT',
        message: '工作流 JSON 文件格式不合法，请确认导出来源完整',
        issues: parsed.issues,
      });
    }

    const { definition, nameOverride } = parsed;
    const baseName = (nameOverride ?? definition.workflow.name).trim();
    let finalName = baseName;
    if (!nameOverride) {
      const escapedPrefix = baseName.replace(/[%_\\]/g, '\\$&');
      const existingRows = await this.db
        .select({ name: workflows.name })
        .from(workflows)
        .where(sql`${workflows.name} like ${`${escapedPrefix}%`} escape '\\'`);
      const existingNames = new Set(existingRows.map((item) => item.name));
      if (existingNames.has(finalName)) {
        let suffix = 1;
        while (
          existingNames.has(
            suffix === 1
              ? `${baseName}（导入）`
              : `${baseName}（导入 ${suffix}）`,
          )
        ) {
          suffix += 1;
        }
        finalName =
          suffix === 1
            ? `${baseName}（导入）`
            : `${baseName}（导入 ${suffix}）`;
      }
    }

    const warnings: WorkflowImportWarning[] = [];
    const referencedAgents = collectReferencedAgentCodes(
      definition.workflow.business,
    );
    if (referencedAgents.length > 0) {
      let availableIds: Set<string> | undefined;
      let unavailable = '当前环境未开放智能体目录查询';
      if (this.workbench) {
        try {
          const agents = await this.workbench.listAgents();
          availableIds = new Set(agents.map((agent) => agent.id));
        } catch (error) {
          if (!(error instanceof UnsupportedCapabilityError))
            unavailable = '当前无法查询智能体目录';
        }
      }
      for (const { nodeId, agentCode } of referencedAgents) {
        if (availableIds?.has(agentCode)) continue;
        warnings.push({
          code: availableIds
            ? 'MISSING_AGENT_REFERENCE'
            : 'UNVERIFIED_AGENT_REFERENCE',
          nodeId,
          message: availableIds
            ? `智能体「${agentCode}」不在当前可用目录中，请重新选择`
            : `${unavailable}，智能体「${agentCode}」未核验，请在对应节点确认`,
        });
      }
    }

    const created = await this.create(
      {
        name: finalName,
        canvas: definition.workflow.canvas,
        business: definition.workflow.business,
      },
      currentUser,
    );

    const sanitizedTriggers = definition.triggers.map((trigger) => ({
      workflowId: created.id,
      name: trigger.name,
      type: trigger.type,
      config: sanitizeTriggerConfigForTransfer(trigger.config),
      enabled: false,
    }));

    const triggerRows =
      sanitizedTriggers.length > 0
        ? await this.db
            .insert(workflowTriggers)
            .values(sanitizedTriggers)
            .returning()
        : [];

    if (triggerRows.length > 0) {
      warnings.push({
        code: 'TRIGGER_DISABLED_BY_DEFAULT',
        message: `已导入 ${triggerRows.length} 个触发器并默认停用，请确认配置后按需启用`,
      });
      if (triggerRows.some((trigger) => trigger.type === 'webhook')) {
        warnings.push({
          code: 'TRIGGER_SECRET_REQUIRED',
          message:
            'Webhook 触发器的校验密钥不包含在导出文件中，启用前请重新配置',
        });
      }
    }

    const validation = validateWorkflowDraft({
      workflowId: created.id,
      canvas: created.canvas,
      business: created.business,
    });
    for (const issue of validation.issues) {
      warnings.push({
        code: 'DRAFT_VALIDATION_ISSUE',
        message: issue.message,
        ...(issue.nodeId ? { nodeId: issue.nodeId } : {}),
      });
    }

    return {
      workflow: created,
      triggers: triggerRows.map((row) => ({
        id: row.id,
        name: row.name,
        type: row.type,
        enabled: row.enabled,
      })),
      warnings,
      validation,
    };
  }

  async saveDraft(
    workflowId: string,
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<WorkflowDraftView> {
    const existing = await this.requireRow(workflowId, currentUser);
    const parsed = saveDraftSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_DRAFT',
        message: '工作流画布或业务配置不合法',
        issues: parsed.error.issues.map(
          (issue) => `${issue.path.join('.')}: ${issue.message}`,
        ),
      });
    }
    const [row] = await this.db
      .update(workflows)
      .set({
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        canvas: parsed.data.canvas,
        businessConfig: parsed.data.business,
        draftRevision: sql`${workflows.draftRevision} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(workflows.id, existing.id),
          eq(workflows.draftRevision, parsed.data.expectedDraftRevision),
        ),
      )
      .returning();
    if (!row) {
      throw new ConflictException({
        code: 'DRAFT_REVISION_CONFLICT',
        message: '草稿已被其他窗口修改，请刷新后再保存',
      });
    }
    return this.toView(row);
  }

  async validateDraft(
    workflowId: string,
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<WorkflowValidationResult> {
    const row = await this.requireRow(workflowId, currentUser);
    let canvas = row.canvas;
    let business = row.businessConfig;
    const hasDraftPayload =
      body !== undefined &&
      body !== null &&
      typeof body === 'object' &&
      Object.keys(body as Record<string, unknown>).length > 0;
    if (hasDraftPayload) {
      const parsed = validateDraftSchema.safeParse(body);
      if (!parsed.success) {
        throw new BadRequestException({
          code: 'INVALID_DRAFT',
          message: '工作流画布或业务配置不合法',
          issues: parsed.error.issues.map(
            (issue) => `${issue.path.join('.')}: ${issue.message}`,
          ),
        });
      }
      canvas = parsed.data.canvas;
      business = parsed.data.business;
    }
    return validateWorkflowDraft({
      workflowId: row.id,
      canvas,
      business,
    });
  }

  async publish(
    workflowId: string,
    currentUser?: WorkbenchUserIdentity,
    body?: unknown,
  ): Promise<PublishResult> {
    const initial = await this.requireRow(workflowId, currentUser);
    const hasOptions =
      body !== undefined &&
      body !== null &&
      typeof body === 'object' &&
      Object.keys(body as Record<string, unknown>).length > 0;
    const parsedOptions = hasOptions
      ? publishOptionsSchema.safeParse(body)
      : { success: true as const, data: {} };
    if (!parsedOptions.success) {
      throw new BadRequestException({
        code: 'INVALID_PUBLISH_OPTIONS',
        message: parsedOptions.error.issues[0]?.message ?? '发布参数格式不合法',
      });
    }

    return this.db.transaction(async (tx) => {
      // 同一工作流在发布完整期间持有事务锁，避免并发分配相同版本号。
      const [row] = await tx
        .select()
        .from(workflows)
        .where(eq(workflows.id, initial.id))
        .limit(1)
        .for('update');
      if (!row) throw new NotFoundException(`工作流不存在: ${workflowId}`);
      if (currentUser && row.ownerUserId !== currentUser.userId) {
        throw new ForbiddenException({
          code: 'WORKFLOW_FORBIDDEN',
          message: '无权访问其他用户的工作流资源',
        });
      }
      if (
        (parsedOptions.data.expectedDraftRevision ?? initial.draftRevision) !==
        row.draftRevision
      ) {
        throw new ConflictException({
          code: 'DRAFT_REVISION_CONFLICT',
          message: '草稿已被其他窗口修改，请刷新后再发布',
        });
      }

      const snapshot = { canvas: row.canvas, business: row.businessConfig };
      const enabledTriggers = await tx
        .select({
          name: workflowTriggers.name,
          type: workflowTriggers.type,
          config: workflowTriggers.config,
        })
        .from(workflowTriggers)
        .where(
          and(
            eq(workflowTriggers.workflowId, row.id),
            eq(workflowTriggers.enabled, true),
          ),
        );
      for (const trigger of enabledTriggers)
        assertTriggerCompatible(
          trigger.type,
          trigger.config,
          snapshot,
          trigger.name,
        );

      const existingVersions = await tx
        .select({
          version: workflowVersions.version,
          versionLabel: workflowVersions.versionLabel,
        })
        .from(workflowVersions)
        .where(eq(workflowVersions.workflowId, row.id))
        .orderBy(desc(workflowVersions.version));
      let conductorVersion: number | null;
      try {
        conductorVersion = await this.conductor.getWorkflowDefinitionVersion(
          toConductorWorkflowName(row.id),
        );
      } catch {
        throw new BadGatewayException({
          code: 'CONDUCTOR_QUERY_FAILED',
          message: '无法确认引擎定义版本，本次未发布',
        });
      }
      const version =
        Math.max(
          row.publishedVersion ?? 0,
          conductorVersion ?? 0,
          ...existingVersions.map((item) => item.version),
        ) + 1;
      const latestLabel =
        existingVersions.length > 0
          ? formatSemverLabel(
              existingVersions[0].version,
              existingVersions[0].versionLabel,
            )
          : row.publishedVersion !== null
            ? formatSemverLabel(row.publishedVersion, row.publishedVersionLabel)
            : null;
      const versionLabel =
        parsedOptions.data.versionLabel ??
        bumpSemver(latestLabel, parsedOptions.data.bump ?? 'patch');
      const usedLabels = new Set(
        existingVersions.map((item) =>
          formatSemverLabel(item.version, item.versionLabel),
        ),
      );
      if (usedLabels.has(versionLabel)) {
        throw new BadRequestException({
          code: 'VERSION_LABEL_CONFLICT',
          message: `版本号 v${versionLabel} 已存在，请使用更高的 3 位版本号`,
        });
      }

      let compiled: ReturnType<typeof compileWorkflowDraft>;
      try {
        compiled = compileWorkflowDraft({
          workflowId: row.id,
          version,
          canvas: row.canvas,
          business: row.businessConfig,
        });
      } catch (error) {
        if (error instanceof CompileValidationError)
          throw new BadRequestException({
            code: error.code,
            message: error.message,
            issues: error.issues,
          });
        if (error instanceof UnsupportedCompileFeatureError)
          throw new BadRequestException({
            code: error.code,
            message: error.message,
            nodeId: error.nodeId,
            nodeKind: error.nodeKind,
          });
        throw error;
      }
      try {
        await Promise.all(
          compiled.taskDefs.map((taskDef) =>
            this.conductor.ensureTaskDef(taskDef),
          ),
        );
        await this.conductor.registerWorkflow(compiled.workflowDef);
      } catch (error) {
        if (error instanceof ConductorRequestError)
          throw new BadGatewayException({
            code: 'CONDUCTOR_REGISTER_FAILED',
            message: `发布到 Conductor 失败: ${error.message}`,
          });
        throw error;
      }

      const publishedSnapshot: PublishedWorkflowSnapshot = {
        canvas: row.canvas,
        business: row.businessConfig,
        workflowDef: compiled.workflowDef,
        taskDef: compiled.taskDef,
      };
      await tx.insert(workflowVersions).values({
        workflowId: row.id,
        version,
        versionLabel,
        releaseNotes: parsedOptions.data.releaseNotes || null,
        definition: compiled.workflowDef,
        snapshot: publishedSnapshot,
      });
      await tx
        .update(workflows)
        .set({
          publishedVersion: version,
          publishedVersionLabel: versionLabel,
          publishedDraftRevision: row.draftRevision,
          publishedDefinition: compiled.workflowDef,
          publishedSnapshot,
          updatedAt: new Date(),
        })
        .where(eq(workflows.id, row.id));
      return {
        version,
        versionLabel,
        ...compiled,
        publishedInputSchema: getPublishedInputSchema(publishedSnapshot),
        hasUnpublishedChanges: false,
        publishedSnapshot: {
          canvas: publishedSnapshot.canvas,
          business: publishedSnapshot.business,
        },
      };
    });
  }

  /** 发布版本历史列表（含当前生效版本的标记） */
  async listVersions(
    workflowId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<WorkflowVersionView[]> {
    const row = await this.requireRow(workflowId, currentUser);
    const rows = await this.db
      .select({
        version: workflowVersions.version,
        versionLabel: workflowVersions.versionLabel,
        releaseNotes: workflowVersions.releaseNotes,
        definition: workflowVersions.definition,
        createdAt: workflowVersions.createdAt,
      })
      .from(workflowVersions)
      .where(eq(workflowVersions.workflowId, row.id))
      .orderBy(desc(workflowVersions.version));
    const result: WorkflowVersionView[] = rows.map((item) => ({
      version: item.version,
      versionLabel: formatSemverLabel(item.version, item.versionLabel),
      releaseNotes: item.releaseNotes ?? null,
      workflowDef: item.definition,
      createdAt: item.createdAt,
      isCurrent: item.version === row.publishedVersion,
    }));
    // 兼容历史数据：当前已发布版本尚无历史记录时补一条展示
    if (
      row.publishedVersion !== null &&
      row.publishedDefinition &&
      !result.some((item) => item.version === row.publishedVersion)
    ) {
      result.unshift({
        version: row.publishedVersion,
        versionLabel: formatSemverLabel(
          row.publishedVersion,
          row.publishedVersionLabel,
        ),
        releaseNotes: null,
        workflowDef: row.publishedDefinition,
        createdAt: row.updatedAt,
        isCurrent: true,
      });
    }
    return result;
  }

  /**
   * 回滚到历史发布版本：重新校验历史快照并确认引擎侧版本仍存在，
   * 仅切换当前发布指针，不修改草稿，不重写 Conductor 定义。
   */
  async rollback(
    workflowId: string,
    versionParam: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<{
    version: number;
    versionLabel: string;
    workflowDef: ConductorWorkflowDef;
    publishedInputSchema: SchemaField[] | null;
    hasUnpublishedChanges: boolean;
    publishedSnapshot: NonNullable<WorkflowDraftView['publishedSnapshot']>;
  }> {
    const row = await this.requireRow(workflowId, currentUser);
    const versionResult = z.coerce
      .number()
      .int()
      .positive()
      .safeParse(versionParam);
    if (!versionResult.success) {
      throw new BadRequestException('无效的发布版本号');
    }
    const version = versionResult.data;
    const [target] = await this.db
      .select()
      .from(workflowVersions)
      .where(
        sql`${workflowVersions.workflowId} = ${row.id} and ${workflowVersions.version} = ${version}`,
      )
      .limit(1);
    if (!target) {
      throw new NotFoundException(`发布版本不存在: v${version}`);
    }

    const validation = validateWorkflowDraft({
      workflowId: row.id,
      canvas: target.snapshot.canvas,
      business: target.snapshot.business,
    });
    if (!validation.valid) {
      throw new BadRequestException({
        code: 'ROLLBACK_VALIDATION_FAILED',
        message: `历史版本 v${version} 未通过当前校验，无法切换`,
        issues: validation.issues
          .filter((issue) => issue.severity === 'error')
          .map((issue) => issue.message),
      });
    }

    // 确认引擎侧该版本定义仍可用，避免切换后无法启动运行
    try {
      await this.conductor.getWorkflowDefinition(
        toConductorWorkflowName(row.id),
        version,
      );
    } catch (error) {
      if (error instanceof ConductorRequestError) {
        throw new BadGatewayException({
          code: 'CONDUCTOR_VERSION_UNAVAILABLE',
          message: `Conductor 侧不存在版本 v${version} 或无法访问: ${error.message}`,
        });
      }
      throw error;
    }

    const versionLabel = formatSemverLabel(version, target.versionLabel);
    return this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(workflows)
        .where(eq(workflows.id, row.id))
        .for('update');
      if (!locked) throw new NotFoundException('工作流不存在');
      const enabledTriggers = await tx
        .select({
          name: workflowTriggers.name,
          type: workflowTriggers.type,
          config: workflowTriggers.config,
        })
        .from(workflowTriggers)
        .where(
          and(
            eq(workflowTriggers.workflowId, row.id),
            eq(workflowTriggers.enabled, true),
          ),
        );
      for (const trigger of enabledTriggers) {
        assertTriggerCompatible(
          trigger.type,
          trigger.config,
          target.snapshot,
          trigger.name,
        );
      }

      await tx
        .update(workflows)
        .set({
          publishedVersion: version,
          publishedVersionLabel: versionLabel,
          publishedDraftRevision: null,
          publishedDefinition: target.definition,
          publishedSnapshot: target.snapshot,
          updatedAt: new Date(),
        })
        .where(eq(workflows.id, row.id));

      return {
        version,
        versionLabel,
        workflowDef: target.definition,
        publishedInputSchema: getPublishedInputSchema(target.snapshot),
        hasUnpublishedChanges: hasUnpublishedChanges({
          ...locked,
          publishedSnapshot: target.snapshot,
          publishedVersion: version,
        }),
        publishedSnapshot: {
          canvas: target.snapshot.canvas,
          business: target.snapshot.business,
        },
      };
    });
  }

  /**
   * 删除工作流：先清理 Conductor 上已发布定义，再在事务中删除运行投影与草稿行。
   * Conductor 删除失败时保留本地数据并返回 502，避免"本地已删、引擎残留"的不一致。
   */
  async remove(
    workflowId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<void> {
    const row = await this.requireRow(workflowId, currentUser);
    const versionRows = await this.db
      .select({ version: workflowVersions.version })
      .from(workflowVersions)
      .where(eq(workflowVersions.workflowId, row.id));
    const versionsToDelete = new Set<number>(
      versionRows.map((item) => item.version),
    );
    if (row.publishedVersion !== null) {
      versionsToDelete.add(row.publishedVersion);
    }

    const testRuns = await this.db
      .select({ version: workflowRuns.workflowVersion })
      .from(workflowRuns)
      .where(
        and(eq(workflowRuns.workflowId, row.id), eq(workflowRuns.kind, 'test')),
      );
    const testDefinitionName = `ww_test_${row.id}`;
    const testVersions = new Set<number>(testRuns.map((item) => item.version));

    const deleteTargets: Array<{ name: string; version: number }> = [];
    for (const [name, versions] of [
      [toConductorWorkflowName(row.id), versionsToDelete],
      [testDefinitionName, testVersions],
    ] as const) {
      for (const version of versions) {
        deleteTargets.push({ name, version });
      }
    }

    const CONCURRENCY = 6;
    for (let i = 0; i < deleteTargets.length; i += CONCURRENCY) {
      const batch = deleteTargets.slice(i, i + CONCURRENCY);
      await Promise.all(
        batch.map(async ({ name, version }) => {
          try {
            await this.conductor.deleteWorkflowDefinition(name, version);
          } catch (error) {
            if (error instanceof ConductorRequestError) {
              // 引擎侧已不存在的版本无需阻断本地清理
              if (error.status === 404) return;
              throw new BadGatewayException({
                code: 'CONDUCTOR_DELETE_FAILED',
                message: `删除 Conductor 工作流定义 ${name} v${version} 失败: ${error.message}`,
              });
            }
            throw error;
          }
        }),
      );
    }

    await this.db.transaction(async (tx) => {
      // 先清理依赖工作流的外键关联，再删除会话缓存、运行投影、能力与草稿行
      const runRows = await tx
        .select({ conductorWorkflowId: workflowRuns.conductorWorkflowId })
        .from(workflowRuns)
        .where(eq(workflowRuns.workflowId, row.id));
      const conductorIds = runRows
        .map((r) => r.conductorWorkflowId)
        .filter((id) => id.length > 0);
      if (conductorIds.length > 0) {
        await tx
          .delete(workflowRunSessions)
          .where(
            inArray(workflowRunSessions.conductorWorkflowId, conductorIds),
          );
      }
      await tx
        .delete(triggerRecords)
        .where(eq(triggerRecords.workflowId, row.id));
      await tx.delete(workflowRuns).where(eq(workflowRuns.workflowId, row.id));
      await tx
        .delete(workflowCapabilities)
        .where(eq(workflowCapabilities.workflowId, row.id));
      await tx
        .delete(workflowTriggers)
        .where(eq(workflowTriggers.workflowId, row.id));
      await tx
        .delete(workflowVersions)
        .where(eq(workflowVersions.workflowId, row.id));
      await tx.delete(workflows).where(eq(workflows.id, row.id));
    });
  }

  /**
   * 更新工作流启停与并发策略：启停是独立于发布版本的状态，
   * 停用后禁止手动运行、触发器、Webhook 与能力调用，但历史运行与版本仍可查询。
   */
  async updateSettings(
    workflowId: string,
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<WorkflowDraftView> {
    const existing = await this.requireRow(workflowId, currentUser);
    const id = existing.id;
    const parsed = updateSettingsSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_WORKFLOW_SETTINGS',
        message: '工作流设置不合法',
        issues: parsed.error.issues.map(
          (issue) => `${issue.path.join('.')}: ${issue.message}`,
        ),
      });
    }
    const [row] = await this.db
      .update(workflows)
      .set({
        ...(parsed.data.enabled !== undefined
          ? { enabled: parsed.data.enabled }
          : {}),
        ...(parsed.data.concurrencyPolicy !== undefined
          ? { concurrencyPolicy: parsed.data.concurrencyPolicy }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(workflows.id, id))
      .returning();
    if (!row) {
      throw new NotFoundException(`工作流不存在: ${workflowId}`);
    }
    return this.toView(row);
  }

  async requireRow(workflowId: string, currentUser?: WorkbenchUserIdentity) {
    const id = this.parseId(workflowId);
    const [row] = await this.db
      .select()
      .from(workflows)
      .where(eq(workflows.id, id))
      .limit(1);
    if (!row) {
      throw new NotFoundException(`工作流不存在: ${workflowId}`);
    }
    if (currentUser && row.ownerUserId !== currentUser.userId) {
      throw new ForbiddenException({
        code: 'WORKFLOW_FORBIDDEN',
        message: '无权访问其他用户的工作流资源',
      });
    }
    return row;
  }

  private parseId(workflowId: string): string {
    const result = workflowIdSchema.safeParse(workflowId);
    if (!result.success) {
      throw new BadRequestException('无效的工作流 ID');
    }
    return result.data;
  }

  async getNotificationConfig(
    workflowId: string,
    currentUser?: WorkbenchUserIdentity,
  ) {
    const row = await this.requireRow(workflowId, currentUser);
    return (
      row.failureNotificationConfig ?? {
        enabled: false,
        completionMode: 'shared' as const,
        recipientUsers: [],
        recipientRoleIds: [],
      }
    );
  }

  async updateNotificationConfig(
    workflowId: string,
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
  ) {
    await this.requireRow(workflowId, currentUser);
    const schema = z
      .object({
        enabled: z.boolean(),
        completionMode: z.enum(['shared', 'individual']).default('shared'),
        recipientUsers: z.array(z.string().trim().min(1)).max(200).default([]),
        recipientRoleIds: z.array(z.string().trim().min(1)).max(20).default([]),
      })
      .strict();
    const parsed = schema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_NOTIFICATION_CONFIG',
        message: '失败通知配置参数不合法',
      });
    }
    const config = {
      enabled: parsed.data.enabled,
      completionMode: parsed.data.completionMode,
      recipientUsers: Array.from(new Set(parsed.data.recipientUsers)),
      recipientRoleIds: Array.from(new Set(parsed.data.recipientRoleIds)),
    };
    await this.db
      .update(workflows)
      .set({ failureNotificationConfig: config, updatedAt: new Date() })
      .where(eq(workflows.id, workflowId));
    return config;
  }

  /**
   * 事务内保存或新建工作流草稿（带 expectedDraftRevision 乐观锁），供 AX 编排与触发器同事务落库复用。
   */
  async saveDraftInTx(
    tx: Database,
    params: {
      workflowId?: string;
      expectedDraftRevision?: number;
      name: string;
      ownerUserId?: string | null;
      canvas: EditorCanvasDocument;
      business: WorkbenchBusinessConfig;
    },
  ): Promise<{ workflowId: string; draftRevision: number; created: boolean }> {
    if (!params.workflowId) {
      const [createdRow] = await tx
        .insert(workflows)
        .values({
          name: params.name,
          ownerUserId: params.ownerUserId ?? null,
          canvas: params.canvas,
          businessConfig: params.business,
        })
        .returning();
      return {
        workflowId: createdRow.id,
        draftRevision: createdRow.draftRevision,
        created: true,
      };
    }

    if (params.expectedDraftRevision === undefined) {
      throw new BadRequestException({
        code: 'EXPECTED_DRAFT_REVISION_REQUIRED',
        message: '更新已有工作流必须传入 expectedDraftRevision',
      });
    }

    const [updatedRow] = await tx
      .update(workflows)
      .set({
        name: params.name,
        canvas: params.canvas,
        businessConfig: params.business,
        draftRevision: sql`${workflows.draftRevision} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(workflows.id, params.workflowId),
          eq(workflows.draftRevision, params.expectedDraftRevision),
        ),
      )
      .returning();

    if (!updatedRow) {
      throw new ConflictException({
        code: 'DRAFT_REVISION_CONFLICT',
        message: '草稿已被其他窗口修改，请刷新后再保存',
      });
    }
    return {
      workflowId: updatedRow.id,
      draftRevision: updatedRow.draftRevision,
      created: false,
    };
  }

  private toView(row: typeof workflows.$inferSelect): WorkflowDraftView {
    return {
      id: row.id,
      name: row.name,
      canvas: row.canvas,
      business: row.businessConfig,
      draftRevision: row.draftRevision,
      publishedVersion: row.publishedVersion,
      publishedVersionLabel:
        row.publishedVersion !== null
          ? formatSemverLabel(row.publishedVersion, row.publishedVersionLabel)
          : null,
      hasUnpublishedChanges: hasUnpublishedChanges(row),
      publishedInputSchema: getPublishedInputSchema(row.publishedSnapshot),
      publishedDefinition: row.publishedDefinition,
      publishedSnapshot: row.publishedSnapshot
        ? {
            canvas: row.publishedSnapshot.canvas,
            business: row.publishedSnapshot.business,
          }
        : null,
      enabled: row.enabled,
      concurrencyPolicy: row.concurrencyPolicy,
      updatedAt: row.updatedAt,
    };
  }
}

function getPublishedInputSchema(
  snapshot: PublishedWorkflowSnapshot | null,
): SchemaField[] | null {
  if (!snapshot) return null;
  const start = snapshot.canvas.nodes.find((node) => node.kind === 'start');
  const config = start ? snapshot.business.nodes[start.id] : undefined;
  return config?.kind === 'start' ? config.inputSchema : null;
}

function hasUnpublishedChanges(row: {
  publishedVersion: number | null;
  draftRevision: number;
  publishedDraftRevision: number | null;
  canvas: EditorCanvasDocument;
  businessConfig: WorkbenchBusinessConfig;
  publishedSnapshot: PublishedWorkflowSnapshot | null;
}): boolean {
  if (row.publishedVersion === null) return false;
  if (!row.publishedSnapshot) {
    return row.draftRevision > (row.publishedDraftRevision ?? 0);
  }
  return (
    !isDeepStrictEqual(row.canvas, row.publishedSnapshot.canvas) ||
    !isDeepStrictEqual(row.businessConfig, row.publishedSnapshot.business)
  );
}
