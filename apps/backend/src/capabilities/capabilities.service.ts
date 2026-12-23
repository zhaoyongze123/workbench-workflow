import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { jsonValueSchema, type JsonValue } from '@workbench-workflow/contracts';
import { DATABASE, type Database } from '../common/database/database.module.js';
import {
  workflowCapabilities,
  workflowShares,
  workflowTriggers,
  workflows,
  type CapabilityManifest,
  type PublishedWorkflowSnapshot,
  type TriggerType,
} from '../common/database/schema.js';
import { ExecutionsService } from '../executions/executions.service.js';
import { validateWorkflowDraft } from '../workflows/workflow-validation.js';
import { WorkflowsService } from '../workflows/workflows.service.js';

const capabilityKeySchema = z
  .string()
  .min(2)
  .max(120)
  .regex(/^[a-z][a-z0-9-_]*$/, '能力标识需小写字母开头，仅包含小写字母、数字、-、_');

const createShareSchema = z
  .object({ name: z.string().min(1).max(200).optional() })
  .strict();

const importShareSchema = z
  .object({ name: z.string().min(1).max(200).optional() })
  .strict();

const createCapabilitySchema = z
  .object({
    key: capabilityKeySchema,
    name: z.string().min(1).max(200).optional(),
  })
  .strict();

const invokeSchema = z
  .object({
    input: z.record(z.string(), jsonValueSchema).default({}),
  })
  .strict();

export interface ShareView {
  id: string;
  workflowId: string;
  workflowName: string | null;
  name: string;
  version: number;
  token: string;
  enabled: boolean;
  triggerCount: number;
  createdAt: Date;
}

export interface CapabilityView {
  id: string;
  workflowId: string;
  workflowName: string | null;
  key: string;
  name: string;
  version: number;
  enabled: boolean;
  manifest: CapabilityManifest;
  createdAt: Date;
  updatedAt: Date;
}

export interface CapabilityCompatibilityView {
  capabilityId: string;
  key: string;
  capabilityVersion: number;
  currentVersion: number | null;
  compatible: boolean;
  needsUpgrade: boolean;
  differences: string[];
}

/**
 * 分享与能力开放：
 * - 分享固定发布版本快照与触发器配置，导入生成独立草稿且触发器默认停用；
 * - 能力开放用稳定 key 指向固定发布版本，支持关闭/重新开放与版本兼容检查/升级；
 * - 外部调用能力按开放时版本启动，统一走 ExecutionsService 的投影与触发记录。
 */
@Injectable()
export class CapabilitiesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly workflows: WorkflowsService,
    private readonly executions: ExecutionsService,
  ) {}

  async listSharesGlobal(): Promise<ShareView[]> {
    const rows = await this.db
      .select({ share: workflowShares, workflowName: workflows.name })
      .from(workflowShares)
      .innerJoin(workflows, eq(workflowShares.workflowId, workflows.id))
      .orderBy(desc(workflowShares.createdAt));
    return rows.map((row) => this.toShareView(row.share, row.workflowName));
  }

  async listSharesForWorkflow(workflowId: string): Promise<ShareView[]> {
    const workflow = await this.workflows.requireRow(workflowId);
    const rows = await this.db
      .select()
      .from(workflowShares)
      .where(eq(workflowShares.workflowId, workflow.id))
      .orderBy(desc(workflowShares.createdAt));
    return rows.map((row) => this.toShareView(row, workflow.name));
  }

  async createShare(workflowId: string, body: unknown): Promise<ShareView> {
    const workflow = await this.workflows.requireRow(workflowId);
    const parsed = createShareSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException('分享参数不合法');
    }
    if (workflow.publishedVersion === null || !workflow.publishedSnapshot) {
      throw new BadRequestException({
        code: 'WORKFLOW_NOT_PUBLISHED',
        message: '工作流尚未发布，无法分享定义快照',
      });
    }
    const triggers = await this.db
      .select()
      .from(workflowTriggers)
      .where(eq(workflowTriggers.workflowId, workflow.id));
    const triggerSnapshot = triggers.map((trigger) => ({
      name: trigger.name,
      type: trigger.type as TriggerType,
      config: sanitizeTriggerConfig(trigger.config),
    }));
    const token = randomBytes(24).toString('hex');
    const [row] = await this.db
      .insert(workflowShares)
      .values({
        workflowId: workflow.id,
        name:
          parsed.data.name ??
          `${workflow.name} v${workflow.publishedVersion} 分享`,
        version: workflow.publishedVersion,
        token,
        snapshot: workflow.publishedSnapshot,
        triggerSnapshot,
      })
      .returning();
    return this.toShareView(row, workflow.name);
  }

  async revokeShare(shareId: string): Promise<ShareView> {
    const parsedId = z.string().uuid().safeParse(shareId);
    if (!parsedId.success) throw new BadRequestException('无效的分享 ID');
    const [row] = await this.db
      .update(workflowShares)
      .set({ enabled: false })
      .where(eq(workflowShares.id, parsedId.data))
      .returning();
    if (!row) throw new NotFoundException(`分享不存在: ${shareId}`);
    const workflow = await this.workflows.requireRow(row.workflowId);
    return this.toShareView(row, workflow.name);
  }

  async getShareByToken(token: string): Promise<{
    id: string;
    name: string;
    workflowName: string;
    version: number;
    enabled: boolean;
    triggerCount: number;
    manifest: CapabilityManifest;
    createdAt: Date;
  }> {
    const { share, workflowName } = await this.requireShareByToken(token);
    return {
      id: share.id,
      name: share.name,
      workflowName,
      version: share.version,
      enabled: share.enabled,
      triggerCount: share.triggerSnapshot.length,
      manifest: buildManifest(share.snapshot),
      createdAt: share.createdAt,
    };
  }

  /**
   * 导入分享：以分享快照创建独立的新工作流草稿，默认停用并返回校验问题；
   * 分享中的触发器一并导入但默认停用，需重新绑定校验后手动启用。
   */
  async importShareByToken(token: string, body: unknown): Promise<{
    workflow: Awaited<ReturnType<WorkflowsService['create']>>;
    triggers: Array<{
      id: string;
      name: string;
      type: TriggerType;
      enabled: boolean;
    }>;
    validation: ReturnType<typeof validateWorkflowDraft>;
  }> {
    const parsed = importShareSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException('导入参数不合法');
    const { share, workflowName } = await this.requireShareByToken(token);
    if (!share.enabled) {
      throw new BadRequestException({
        code: 'SHARE_DISABLED',
        message: '该分享已撤销，无法导入',
      });
    }
    const validation = validateWorkflowDraft({
      workflowId: share.workflowId,
      canvas: share.snapshot.canvas,
      business: share.snapshot.business,
    });
    const workflow = await this.workflows.create({
      name: parsed.data.name ?? `${workflowName}（导入）`,
      canvas: share.snapshot.canvas,
      business: share.snapshot.business,
    });
    // 导入草稿默认停用，避免未校验绑定前被触发
    await this.db
      .update(workflows)
      .set({ enabled: false, updatedAt: new Date() })
      .where(eq(workflows.id, workflow.id));
    const triggerRows =
      share.triggerSnapshot.length > 0
        ? await this.db
            .insert(workflowTriggers)
            .values(
              share.triggerSnapshot.map((item) => ({
                workflowId: workflow.id,
                name: item.name,
                type: item.type,
                config: item.config,
                enabled: false,
              })),
            )
            .returning()
        : [];
    return {
      workflow: { ...workflow, enabled: false },
      triggers: triggerRows.map((row) => ({
        id: row.id,
        name: row.name,
        type: row.type,
        enabled: row.enabled,
      })),
      validation,
    };
  }

  async listCapabilitiesGlobal(): Promise<CapabilityView[]> {
    const rows = await this.db
      .select({
        capability: workflowCapabilities,
        workflowName: workflows.name,
      })
      .from(workflowCapabilities)
      .innerJoin(workflows, eq(workflowCapabilities.workflowId, workflows.id))
      .orderBy(desc(workflowCapabilities.updatedAt));
    return rows.map((row) =>
      this.toCapabilityView(row.capability, row.workflowName),
    );
  }

  async listCapabilitiesForWorkflow(
    workflowId: string,
  ): Promise<CapabilityView[]> {
    const workflow = await this.workflows.requireRow(workflowId);
    const rows = await this.db
      .select()
      .from(workflowCapabilities)
      .where(eq(workflowCapabilities.workflowId, workflow.id))
      .orderBy(desc(workflowCapabilities.updatedAt));
    return rows.map((row) => this.toCapabilityView(row, workflow.name));
  }

  async openCapability(
    workflowId: string,
    body: unknown,
  ): Promise<CapabilityView> {
    const workflow = await this.workflows.requireRow(workflowId);
    const parsed = createCapabilitySchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_CAPABILITY',
        message: '能力配置不合法',
        issues: parsed.error.issues.map(
          (issue) => `${issue.path.join('.')}: ${issue.message}`,
        ),
      });
    }
    if (workflow.publishedVersion === null || !workflow.publishedSnapshot) {
      throw new BadRequestException({
        code: 'WORKFLOW_NOT_PUBLISHED',
        message: '工作流尚未发布，无法开放能力',
      });
    }
    const [existing] = await this.db
      .select({ id: workflowCapabilities.id })
      .from(workflowCapabilities)
      .where(eq(workflowCapabilities.key, parsed.data.key))
      .limit(1);
    if (existing) {
      throw new BadRequestException({
        code: 'CAPABILITY_KEY_EXISTS',
        message: `能力标识已存在: ${parsed.data.key}`,
      });
    }
    const [row] = await this.db
      .insert(workflowCapabilities)
      .values({
        workflowId: workflow.id,
        key: parsed.data.key,
        name: parsed.data.name ?? workflow.name,
        version: workflow.publishedVersion,
        enabled: true,
        snapshot: workflow.publishedSnapshot,
        manifest: buildManifest(workflow.publishedSnapshot),
      })
      .returning();
    return this.toCapabilityView(row, workflow.name);
  }

  async setCapabilityEnabled(
    capabilityId: string,
    enabled: boolean,
  ): Promise<CapabilityView> {
    const existing = await this.requireCapability(capabilityId);
    const [row] = await this.db
      .update(workflowCapabilities)
      .set({ enabled, updatedAt: new Date() })
      .where(eq(workflowCapabilities.id, existing.capability.id))
      .returning();
    return this.toCapabilityView(row, existing.workflowName);
  }

  async getCapabilityCompatibility(
    capabilityId: string,
  ): Promise<CapabilityCompatibilityView> {
    const existing = await this.requireCapability(capabilityId);
    return this.computeCompatibility(existing.capability);
  }

  /** 升级能力到当前发布版本：仅当新旧输入/输出契约兼容时允许，保证调用方不被破坏 */
  async upgradeCapability(capabilityId: string): Promise<CapabilityView> {
    const existing = await this.requireCapability(capabilityId);
    const compatibility = await this.computeCompatibility(existing.capability);
    if (compatibility.currentVersion === null) {
      throw new BadRequestException({
        code: 'CAPABILITY_WORKFLOW_NOT_PUBLISHED',
        message: '工作流当前没有已发布版本，无法升级能力',
      });
    }
    if (!compatibility.compatible) {
      throw new BadRequestException({
        code: 'CAPABILITY_INCOMPATIBLE',
        message: `新版本与能力契约不兼容: ${compatibility.differences.join('；')}`,
        issues: compatibility.differences,
      });
    }
    const workflow = await this.workflows.requireRow(existing.capability.workflowId);
    if (!workflow.publishedSnapshot) {
      throw new BadRequestException('工作流缺少已发布快照');
    }
    const [row] = await this.db
      .update(workflowCapabilities)
      .set({
        version: compatibility.currentVersion,
        snapshot: workflow.publishedSnapshot,
        manifest: buildManifest(workflow.publishedSnapshot),
        updatedAt: new Date(),
      })
      .where(eq(workflowCapabilities.id, existing.capability.id))
      .returning();
    return this.toCapabilityView(row, workflow.name);
  }

  async getOpenCapability(key: string): Promise<{
    key: string;
    name: string;
    version: number;
    enabled: boolean;
    manifest: CapabilityManifest;
  }> {
    const capability = await this.requireCapabilityByKey(key);
    if (!capability.enabled) {
      throw new BadRequestException({
        code: 'CAPABILITY_CLOSED',
        message: `能力 ${key} 已关闭`,
      });
    }
    return {
      key: capability.key,
      name: capability.name,
      version: capability.version,
      enabled: capability.enabled,
      manifest: capability.manifest,
    };
  }

  async invokeCapabilityByKey(key: string, body: unknown) {
    const parsed = invokeSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_CAPABILITY_INPUT',
        message: '能力调用输入必须包含 input 对象',
      });
    }
    const capability = await this.requireCapabilityByKey(key);
    if (!capability.enabled) {
      throw new BadRequestException({
        code: 'CAPABILITY_CLOSED',
        message: `能力 ${key} 已关闭`,
      });
    }
    const result = await this.executions.startPinnedRun(
      capability.workflowId,
      capability.version,
      capability.snapshot as PublishedWorkflowSnapshot,
      parsed.data.input,
      { source: 'capability' },
    );
    return { capabilityKey: capability.key, version: capability.version, ...result };
  }

  private async computeCompatibility(
    capability: typeof workflowCapabilities.$inferSelect,
  ): Promise<CapabilityCompatibilityView> {
    const workflow = await this.workflows.requireRow(capability.workflowId);
    if (workflow.publishedVersion === null || !workflow.publishedSnapshot) {
      return {
        capabilityId: capability.id,
        key: capability.key,
        capabilityVersion: capability.version,
        currentVersion: null,
        compatible: false,
        needsUpgrade: true,
        differences: ['工作流当前没有已发布版本'],
      };
    }
    const latestManifest = buildManifest(workflow.publishedSnapshot);
    const differences = diffManifests(capability.manifest, latestManifest);
    return {
      capabilityId: capability.id,
      key: capability.key,
      capabilityVersion: capability.version,
      currentVersion: workflow.publishedVersion,
      compatible: differences.length === 0,
      needsUpgrade: workflow.publishedVersion !== capability.version,
      differences,
    };
  }

  private async requireShareByToken(token: string) {
    const [row] = await this.db
      .select({ share: workflowShares, workflowName: workflows.name })
      .from(workflowShares)
      .innerJoin(workflows, eq(workflowShares.workflowId, workflows.id))
      .where(eq(workflowShares.token, token))
      .limit(1);
    if (!row) throw new NotFoundException('分享不存在或链接无效');
    return row;
  }

  private async requireCapability(capabilityId: string) {
    const parsedId = z.string().uuid().safeParse(capabilityId);
    if (!parsedId.success) throw new BadRequestException('无效的能力 ID');
    const [row] = await this.db
      .select({ capability: workflowCapabilities, workflowName: workflows.name })
      .from(workflowCapabilities)
      .innerJoin(workflows, eq(workflowCapabilities.workflowId, workflows.id))
      .where(eq(workflowCapabilities.id, parsedId.data))
      .limit(1);
    if (!row) throw new NotFoundException(`能力不存在: ${capabilityId}`);
    return row;
  }

  private async requireCapabilityByKey(
    key: string,
  ): Promise<typeof workflowCapabilities.$inferSelect> {
    const [row] = await this.db
      .select()
      .from(workflowCapabilities)
      .where(eq(workflowCapabilities.key, key))
      .limit(1);
    if (!row) throw new NotFoundException(`能力不存在: ${key}`);
    return row;
  }

  private toShareView(
    row: typeof workflowShares.$inferSelect,
    workflowName: string | null,
  ): ShareView {
    return {
      id: row.id,
      workflowId: row.workflowId,
      workflowName,
      name: row.name,
      version: row.version,
      token: row.token,
      enabled: row.enabled,
      triggerCount: row.triggerSnapshot.length,
      createdAt: row.createdAt,
    };
  }

  private toCapabilityView(
    row: typeof workflowCapabilities.$inferSelect,
    workflowName: string | null,
  ): CapabilityView {
    return {
      id: row.id,
      workflowId: row.workflowId,
      workflowName,
      key: row.key,
      name: row.name,
      version: row.version,
      enabled: row.enabled,
      manifest: row.manifest,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}

/** 分享导入时移除 Webhook 密钥等敏感配置，导入后需重新配置 */
function sanitizeTriggerConfig(
  config: Record<string, JsonValue>,
): Record<string, JsonValue> {
  if (!('secret' in config)) return config;
  const cloned = { ...config };
  delete cloned.secret;
  return cloned;
}

function buildManifest(
  snapshot: PublishedWorkflowSnapshot,
): CapabilityManifest {
  const startNode = snapshot.canvas.nodes.find((node) => node.kind === 'start');
  const startConfig = startNode
    ? snapshot.business.nodes[startNode.id]
    : undefined;
  const endNode = snapshot.canvas.nodes.find((node) => node.kind === 'end');
  const endConfig = endNode ? snapshot.business.nodes[endNode.id] : undefined;
  return {
    inputSchema:
      startConfig && startConfig.kind === 'start'
        ? startConfig.inputSchema.map((field) => ({
            name: field.name,
            type: field.type,
            required: field.required ?? false,
          }))
        : [],
    outputs:
      endConfig && endConfig.kind === 'end'
        ? endConfig.outputs.map((output) => ({ name: output.name }))
        : [],
  };
}

/** 兼容检查：已有输入字段不可删除或改类型；必填字段不可放宽为可选？放宽兼容，收紧不兼容；已有输出不可删除 */
function diffManifests(
  previous: CapabilityManifest,
  latest: CapabilityManifest,
): string[] {
  const differences: string[] = [];
  const latestInputs = new Map(
    latest.inputSchema.map((field) => [field.name, field]),
  );
  for (const field of previous.inputSchema) {
    const next = latestInputs.get(field.name);
    if (!next) {
      differences.push(`输入字段 ${field.name} 已在新版本删除`);
      continue;
    }
    if (next.type !== field.type) {
      differences.push(`输入字段 ${field.name} 类型变化: ${field.type} → ${next.type}`);
    }
    if (next.required && !field.required) {
      differences.push(`输入字段 ${field.name} 由可选变为必填`);
    }
  }
  const latestOutputs = new Set(latest.outputs.map((output) => output.name));
  for (const output of previous.outputs) {
    if (!latestOutputs.has(output.name)) {
      differences.push(`输出字段 ${output.name} 已在新版本删除`);
    }
  }
  return differences;
}
