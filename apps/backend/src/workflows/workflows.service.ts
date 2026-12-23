import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq, max, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  CompileValidationError,
  UnsupportedCompileFeatureError,
  businessConfigSchema,
  compileWorkflowDraft,
  editorCanvasDocumentSchema,
  toConductorWorkflowName,
  type ConductorTaskDef,
  type ConductorWorkflowDef,
  type EditorCanvasDocument,
  type WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts';
import { DATABASE, type Database } from '../common/database/database.module.js';
import {
  triggerRecords,
  workflowCapabilities,
  workflowRuns,
  workflowShares,
  workflowTriggers,
  workflowVersions,
  workflows,
  type PublishedWorkflowSnapshot,
  type WorkflowConcurrencyPolicy,
} from '../common/database/schema.js';
import {
  ConductorAdapter,
  ConductorRequestError,
} from '../integrations/conductor/conductor.adapter.js';
import {
  validateWorkflowDraft,
  type WorkflowValidationResult,
} from './workflow-validation.js';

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
  })
  .strict();

export interface WorkflowDraftView {
  id: string;
  name: string;
  canvas: EditorCanvasDocument;
  business: WorkbenchBusinessConfig;
  draftRevision: number;
  publishedVersion: number | null;
  publishedDefinition: ConductorWorkflowDef | null;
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
  workflowDef: ConductorWorkflowDef;
  taskDef: ConductorTaskDef;
}

export interface WorkflowVersionView {
  version: number;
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

@Injectable()
export class WorkflowsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly conductor: ConductorAdapter,
  ) {}

  async list(): Promise<
    Array<{
      id: string;
      name: string;
      draftRevision: number;
      publishedVersion: number | null;
      enabled: boolean;
      concurrencyPolicy: WorkflowConcurrencyPolicy;
      updatedAt: Date;
    }>
  > {
    return this.db
      .select({
        id: workflows.id,
        name: workflows.name,
        draftRevision: workflows.draftRevision,
        publishedVersion: workflows.publishedVersion,
        enabled: workflows.enabled,
        concurrencyPolicy: workflows.concurrencyPolicy,
        updatedAt: workflows.updatedAt,
      })
      .from(workflows)
      .orderBy(desc(workflows.updatedAt));
  }

  async create(body: unknown): Promise<WorkflowDraftView> {
    const parsed = createWorkflowSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_DRAFT',
        message: '工作流画布或业务配置不合法',
        issues: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
      });
    }
    const [row] = await this.db
      .insert(workflows)
      .values({
        name: parsed.data.name,
        canvas: parsed.data.canvas,
        businessConfig: parsed.data.business,
      })
      .returning();
    return this.toView(row);
  }

  async get(workflowId: string): Promise<WorkflowDraftView> {
    const row = await this.requireRow(workflowId);
    return this.toView(row);
  }

  async saveDraft(workflowId: string, body: unknown): Promise<WorkflowDraftView> {
    const id = this.parseId(workflowId);
    const parsed = saveDraftSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_DRAFT',
        message: '工作流画布或业务配置不合法',
        issues: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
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
      .where(eq(workflows.id, id))
      .returning();
    if (!row) {
      throw new NotFoundException(`工作流不存在: ${workflowId}`);
    }
    return this.toView(row);
  }

  async validateDraft(
    workflowId: string,
    body: unknown,
  ): Promise<WorkflowValidationResult> {
    const row = await this.requireRow(workflowId);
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

  async publish(workflowId: string): Promise<PublishResult> {
    const row = await this.requireRow(workflowId);
    // 回滚后 publishedVersion 可能低于历史最大版本，发布版本号必须取历史最大值 +1，避免覆盖 Conductor 已有版本
    const [maxRow] = await this.db
      .select({ version: max(workflowVersions.version) })
      .from(workflowVersions)
      .where(eq(workflowVersions.workflowId, row.id));
    const version =
      Math.max(maxRow?.version ?? 0, row.publishedVersion ?? 0) + 1;

    let compiled: ReturnType<typeof compileWorkflowDraft>;
    try {
      compiled = compileWorkflowDraft({
        workflowId: row.id,
        version,
        canvas: row.canvas,
        business: row.businessConfig,
      });
    } catch (error) {
      if (error instanceof CompileValidationError) {
        throw new BadRequestException({
          code: error.code,
          message: error.message,
          issues: error.issues,
        });
      }
      if (error instanceof UnsupportedCompileFeatureError) {
        throw new BadRequestException({
          code: error.code,
          message: error.message,
          nodeId: error.nodeId,
          nodeKind: error.nodeKind,
        });
      }
      throw error;
    }

    try {
      for (const taskDef of compiled.taskDefs) {
        await this.conductor.ensureTaskDef(taskDef);
      }
      await this.conductor.registerWorkflow(compiled.workflowDef);
    } catch (error) {
      if (error instanceof ConductorRequestError) {
        throw new BadGatewayException({
          code: 'CONDUCTOR_REGISTER_FAILED',
          message: `发布到 Conductor 失败: ${error.message}`,
        });
      }
      throw error;
    }

    const snapshot: PublishedWorkflowSnapshot = {
      canvas: row.canvas,
      business: row.businessConfig,
      workflowDef: compiled.workflowDef,
      taskDef: compiled.taskDef,
    };
    await this.db.transaction(async (tx) => {
      await tx
        .insert(workflowVersions)
        .values({
          workflowId: row.id,
          version,
          definition: compiled.workflowDef,
          snapshot,
        })
        .onConflictDoUpdate({
          target: [workflowVersions.workflowId, workflowVersions.version],
          set: {
            definition: compiled.workflowDef,
            snapshot,
            createdAt: new Date(),
          },
        });
      await tx
        .update(workflows)
        .set({
          publishedVersion: version,
          publishedDefinition: compiled.workflowDef,
          publishedSnapshot: snapshot,
          updatedAt: new Date(),
        })
        .where(eq(workflows.id, row.id));
    });

    return { version, ...compiled };
  }

  /** 发布版本历史列表（含当前生效版本的标记） */
  async listVersions(workflowId: string): Promise<WorkflowVersionView[]> {
    const row = await this.requireRow(workflowId);
    const rows = await this.db
      .select()
      .from(workflowVersions)
      .where(eq(workflowVersions.workflowId, row.id))
      .orderBy(desc(workflowVersions.version));
    const result: WorkflowVersionView[] = rows.map((item) => ({
      version: item.version,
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
  ): Promise<{ version: number; workflowDef: ConductorWorkflowDef }> {
    const row = await this.requireRow(workflowId);
    const versionResult = z.coerce.number().int().positive().safeParse(versionParam);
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

    await this.db
      .update(workflows)
      .set({
        publishedVersion: version,
        publishedDefinition: target.definition,
        publishedSnapshot: target.snapshot,
        updatedAt: new Date(),
      })
      .where(eq(workflows.id, row.id));

    return { version, workflowDef: target.definition };
  }

  /**
   * 删除工作流：先清理 Conductor 上已发布定义，再在事务中删除运行投影与草稿行。
   * Conductor 删除失败时保留本地数据并返回 502，避免"本地已删、引擎残留"的不一致。
   */
  async remove(workflowId: string): Promise<void> {
    const row = await this.requireRow(workflowId);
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
        and(
          eq(workflowRuns.workflowId, row.id),
          eq(workflowRuns.kind, 'test'),
        ),
      );
    const testDefinitionName = `ww_test_${row.id}`;
    const testVersions = new Set<number>(testRuns.map((item) => item.version));

    for (const [name, versions] of [
      [toConductorWorkflowName(row.id), versionsToDelete],
      [testDefinitionName, testVersions],
    ] as const) {
      for (const version of versions) {
        try {
          await this.conductor.deleteWorkflowDefinition(name, version);
        } catch (error) {
          if (error instanceof ConductorRequestError) {
            // 引擎侧已不存在的版本无需阻断本地清理
            if (error.status === 404) continue;
            throw new BadGatewayException({
              code: 'CONDUCTOR_DELETE_FAILED',
              message: `删除 Conductor 工作流定义 ${name} v${version} 失败: ${error.message}`,
            });
          }
          throw error;
        }
      }
    }

    await this.db.transaction(async (tx) => {
      // 先清理依赖工作流的外键关联，再删除运行投影、分享、能力与草稿行
      await tx
        .delete(triggerRecords)
        .where(eq(triggerRecords.workflowId, row.id));
      await tx.delete(workflowRuns).where(eq(workflowRuns.workflowId, row.id));
      await tx
        .delete(workflowShares)
        .where(eq(workflowShares.workflowId, row.id));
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
  ): Promise<WorkflowDraftView> {
    const id = this.parseId(workflowId);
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

  async requireRow(workflowId: string) {
    const id = this.parseId(workflowId);
    const [row] = await this.db.select().from(workflows).where(eq(workflows.id, id)).limit(1);
    if (!row) {
      throw new NotFoundException(`工作流不存在: ${workflowId}`);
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

  private toView(row: typeof workflows.$inferSelect): WorkflowDraftView {
    return {
      id: row.id,
      name: row.name,
      canvas: row.canvas,
      business: row.businessConfig,
      draftRevision: row.draftRevision,
      publishedVersion: row.publishedVersion,
      publishedDefinition: row.publishedDefinition,
      enabled: row.enabled,
      concurrencyPolicy: row.concurrencyPolicy,
      updatedAt: row.updatedAt,
    };
  }
}
