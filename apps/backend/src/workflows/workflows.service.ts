import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { desc, eq, sql } from 'drizzle-orm';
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
  workflows,
  workflowRuns,
  type PublishedWorkflowSnapshot,
} from '../common/database/schema.js';
import {
  ConductorAdapter,
  ConductorRequestError,
} from '../integrations/conductor/conductor.adapter.js';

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
  updatedAt: Date;
}

export interface PublishResult {
  version: number;
  workflowDef: ConductorWorkflowDef;
  taskDef: ConductorTaskDef;
}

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
      updatedAt: Date;
    }>
  > {
    return this.db
      .select({
        id: workflows.id,
        name: workflows.name,
        draftRevision: workflows.draftRevision,
        publishedVersion: workflows.publishedVersion,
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

  async publish(workflowId: string): Promise<PublishResult> {
    const row = await this.requireRow(workflowId);
    const version = (row.publishedVersion ?? 0) + 1;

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
      await this.conductor.ensureTaskDef(compiled.taskDef);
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
    await this.db
      .update(workflows)
      .set({
        publishedVersion: version,
        publishedDefinition: compiled.workflowDef,
        publishedSnapshot: snapshot,
        updatedAt: new Date(),
      })
      .where(eq(workflows.id, row.id));

    return { version, ...compiled };
  }

  /**
   * 删除工作流：先清理 Conductor 上已发布定义，再在事务中删除运行投影与草稿行。
   * Conductor 删除失败时保留本地数据并返回 502，避免"本地已删、引擎残留"的不一致。
   */
  async remove(workflowId: string): Promise<void> {
    const row = await this.requireRow(workflowId);

    if (row.publishedVersion !== null) {
      try {
        await this.conductor.deleteWorkflowDefinition(
          toConductorWorkflowName(row.id),
          row.publishedVersion,
        );
      } catch (error) {
        if (error instanceof ConductorRequestError) {
          throw new BadGatewayException({
            code: 'CONDUCTOR_DELETE_FAILED',
            message: `删除 Conductor 工作流定义失败: ${error.message}`,
          });
        }
        throw error;
      }
    }

    await this.db.transaction(async (tx) => {
      await tx.delete(workflowRuns).where(eq(workflowRuns.workflowId, row.id));
      await tx.delete(workflows).where(eq(workflows.id, row.id));
    });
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
      updatedAt: row.updatedAt,
    };
  }
}
