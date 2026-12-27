import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Actor } from '@basilos-ai/workbench-sdk';
import {
  jsonValueSchema,
  type SchemaField,
} from '@workbench-workflow/contracts';
import { DATABASE, type Database } from '../common/database/database.module.js';
import {
  workflowCapabilities,
  workflows,
  type CapabilityManifest,
  type PublishedWorkflowSnapshot,
} from '../common/database/schema.js';
import { ExecutionsService } from '../executions/executions.service.js';
import type { WorkbenchUserIdentity } from '../integrations/workbench/workbench.port.js';
import { WorkflowsService } from '../workflows/workflows.service.js';

const capabilityKeySchema = z
  .string()
  .min(2)
  .max(120)
  .regex(
    /^[a-z][a-z0-9-_]*$/,
    '能力标识需小写字母开头，仅包含小写字母、数字、-、_',
  );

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
 * 能力开放：
 * - 用稳定 key 指向固定发布版本，支持关闭/重新开放与版本兼容检查/升级；
 * - 外部调用能力按开放时版本启动，统一走 ExecutionsService 的投影与触发记录。
 */
@Injectable()
export class CapabilitiesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly workflows: WorkflowsService,
    private readonly executions: ExecutionsService,
  ) {}

  async listCapabilitiesGlobal(
    currentUser?: WorkbenchUserIdentity,
  ): Promise<CapabilityView[]> {
    const baseQuery = this.db
      .select({
        id: workflowCapabilities.id,
        workflowId: workflowCapabilities.workflowId,
        workflowName: workflows.name,
        key: workflowCapabilities.key,
        name: workflowCapabilities.name,
        version: workflowCapabilities.version,
        enabled: workflowCapabilities.enabled,
        manifest: workflowCapabilities.manifest,
        createdAt: workflowCapabilities.createdAt,
        updatedAt: workflowCapabilities.updatedAt,
      })
      .from(workflowCapabilities)
      .innerJoin(workflows, eq(workflowCapabilities.workflowId, workflows.id));
    if (currentUser) {
      return baseQuery
        .where(eq(workflows.ownerUserId, currentUser.userId))
        .orderBy(desc(workflowCapabilities.updatedAt));
    }
    return baseQuery.orderBy(desc(workflowCapabilities.updatedAt));
  }

  async listCapabilitiesForWorkflow(
    workflowId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<CapabilityView[]> {
    const workflow = await this.workflows.requireRow(workflowId, currentUser);
    const rows = await this.db
      .select({
        id: workflowCapabilities.id,
        workflowId: workflowCapabilities.workflowId,
        key: workflowCapabilities.key,
        name: workflowCapabilities.name,
        version: workflowCapabilities.version,
        enabled: workflowCapabilities.enabled,
        manifest: workflowCapabilities.manifest,
        createdAt: workflowCapabilities.createdAt,
        updatedAt: workflowCapabilities.updatedAt,
      })
      .from(workflowCapabilities)
      .where(eq(workflowCapabilities.workflowId, workflow.id))
      .orderBy(desc(workflowCapabilities.updatedAt));
    return rows.map((row) => ({ ...row, workflowName: workflow.name }));
  }

  async openCapability(
    workflowId: string,
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<CapabilityView> {
    const workflow = await this.workflows.requireRow(workflowId, currentUser);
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
    currentUser?: WorkbenchUserIdentity,
  ): Promise<CapabilityView> {
    const existing = await this.requireCapability(capabilityId, currentUser);
    const [row] = await this.db
      .update(workflowCapabilities)
      .set({ enabled, updatedAt: new Date() })
      .where(eq(workflowCapabilities.id, existing.capability.id))
      .returning();
    return this.toCapabilityView(row, existing.workflowName);
  }

  async getCapabilityCompatibility(
    capabilityId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<CapabilityCompatibilityView> {
    const existing = await this.requireCapability(capabilityId, currentUser);
    return this.computeCompatibility(existing.capability);
  }

  /** 升级能力到当前发布版本：仅当新旧输入/输出契约兼容时允许，保证调用方不被破坏 */
  async upgradeCapability(
    capabilityId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<CapabilityView> {
    const existing = await this.requireCapability(capabilityId, currentUser);
    const workflow = await this.workflows.requireRow(
      existing.capability.workflowId,
      currentUser,
    );
    const compatibility = this.computeCompatibilityWithWorkflow(
      existing.capability,
      workflow,
    );
    if (compatibility.currentVersion === null || !workflow.publishedSnapshot) {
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

  async getOpenCapability(
    key: string,
    actor?: Actor,
  ): Promise<{
    key: string;
    name: string;
    version: number;
    enabled: boolean;
    manifest: CapabilityManifest;
  }> {
    const capability = await this.requireOpenCapability(key, actor);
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

  async invokeCapabilityByKey(key: string, body: unknown, actor?: Actor) {
    const parsed = invokeSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_CAPABILITY_INPUT',
        message: '能力调用输入必须包含 input 对象',
      });
    }
    const capability = await this.requireOpenCapability(key, actor);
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
    return {
      capabilityKey: capability.key,
      version: capability.version,
      ...result,
    };
  }

  /**
   * 公共调用必须由 SDK 已验证 Actor 提供上下文。应用授权由部署配置显式授予，缺失或
   * 配置错误均拒绝；本地网关 bypass 返回 null，因而不能扩大这里的业务授权。
   */
  private async requireOpenCapability(key: string, actor?: Actor) {
    const [row] = await this.db
      .select({
        capability: workflowCapabilities,
        ownerUserId: workflows.ownerUserId,
      })
      .from(workflowCapabilities)
      .innerJoin(workflows, eq(workflowCapabilities.workflowId, workflows.id))
      .where(eq(workflowCapabilities.key, key))
      .limit(1);
    if (!row) throw new NotFoundException(`能力不存在: ${key}`);
    if (!actor) {
      throw new ForbiddenException({
        code: 'CAPABILITY_ACTOR_REQUIRED',
        message: '缺少已验证调用主体',
      });
    }
    if (actor.getIdentityMode() === 'user_delegated') {
      const userId = actor.userId();
      if (!userId || !row.ownerUserId || userId !== row.ownerUserId) {
        throw new ForbiddenException({
          code: 'CAPABILITY_OWNER_REQUIRED',
          message: '用户只能调用自己所有的工作流能力',
        });
      }
    } else if (actor.getIdentityMode() === 'application') {
      if (
        !row.ownerUserId ||
        !isApplicationExplicitlyGranted(
          key,
          row.ownerUserId,
          actor.getApplicationId(),
        )
      ) {
        throw new ForbiddenException({
          code: 'CAPABILITY_APPLICATION_NOT_GRANTED',
          message: '应用未获此工作流能力的显式授权',
        });
      }
    } else {
      throw new ForbiddenException({
        code: 'CAPABILITY_IDENTITY_UNSUPPORTED',
        message: '不支持的能力调用身份',
      });
    }
    return row.capability;
  }

  private async computeCompatibility(
    capability: typeof workflowCapabilities.$inferSelect,
  ): Promise<CapabilityCompatibilityView> {
    const workflow = await this.workflows.requireRow(capability.workflowId);
    return this.computeCompatibilityWithWorkflow(capability, workflow);
  }

  private computeCompatibilityWithWorkflow(
    capability: typeof workflowCapabilities.$inferSelect,
    workflow: Awaited<ReturnType<WorkflowsService['requireRow']>>,
  ): CapabilityCompatibilityView {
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
    const previousInputSchema =
      getStartConfig(capability.snapshot as PublishedWorkflowSnapshot)
        ?.inputSchema ?? [];
    const latestInputSchema =
      getStartConfig(workflow.publishedSnapshot)?.inputSchema ?? [];
    const differences = diffManifests(
      capability.manifest,
      latestManifest,
    ).concat(diffInputSchemas(previousInputSchema, latestInputSchema));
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

  private async requireCapability(
    capabilityId: string,
    currentUser?: WorkbenchUserIdentity,
  ) {
    const parsedId = z.string().uuid().safeParse(capabilityId);
    if (!parsedId.success) throw new BadRequestException('无效的能力 ID');
    const [row] = await this.db
      .select({
        capability: workflowCapabilities,
        workflowName: workflows.name,
        ownerUserId: workflows.ownerUserId,
      })
      .from(workflowCapabilities)
      .innerJoin(workflows, eq(workflowCapabilities.workflowId, workflows.id))
      .where(eq(workflowCapabilities.id, parsedId.data))
      .limit(1);
    if (!row) throw new NotFoundException(`能力不存在: ${capabilityId}`);
    if (currentUser && row.ownerUserId !== currentUser.userId) {
      throw new ForbiddenException({
        code: 'WORKFLOW_FORBIDDEN',
        message: '无权访问其他用户的能力资源',
      });
    }
    return { capability: row.capability, workflowName: row.workflowName };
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

function buildManifest(
  snapshot: PublishedWorkflowSnapshot,
): CapabilityManifest {
  const startConfig = getStartConfig(snapshot);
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

function getStartConfig(snapshot: PublishedWorkflowSnapshot) {
  const startNode = snapshot.canvas.nodes.find((node) => node.kind === 'start');
  const config = startNode ? snapshot.business.nodes[startNode.id] : undefined;
  return config?.kind === 'start' ? config : undefined;
}

const applicationGrantsSchema = z
  .array(
    z
      .object({
        capabilityKey: capabilityKeySchema,
        ownerUserId: z.string().min(1).max(120),
        appId: z.string().min(1).max(200),
      })
      .strict(),
  )
  .max(1000);

/** WORKFLOW_CAPABILITY_APP_GRANTS 是显式授权清单；格式错误、重复条目或缺省值均 fail closed。 */
function isApplicationExplicitlyGranted(
  capabilityKey: string,
  ownerUserId: string,
  appId: string,
): boolean {
  let raw: unknown;
  try {
    raw = JSON.parse(process.env.WORKFLOW_CAPABILITY_APP_GRANTS ?? '[]');
  } catch {
    return false;
  }
  const parsed = applicationGrantsSchema.safeParse(raw);
  if (!parsed.success) return false;
  const seen = new Set<string>();
  for (const grant of parsed.data) {
    const tuple = `${grant.capabilityKey}\u0000${grant.ownerUserId}\u0000${grant.appId}`;
    if (seen.has(tuple)) return false;
    seen.add(tuple);
  }
  return parsed.data.some(
    (grant) =>
      grant.capabilityKey === capabilityKey &&
      grant.ownerUserId === ownerUserId &&
      grant.appId === appId,
  );
}

/** 输出仍按已发布能力 manifest 检查；输入必须比较两个版本快照中的完整 schema。 */
function diffManifests(
  previous: CapabilityManifest,
  latest: CapabilityManifest,
): string[] {
  const differences: string[] = [];
  const latestOutputs = new Set(latest.outputs.map((output) => output.name));
  for (const output of previous.outputs) {
    if (!latestOutputs.has(output.name)) {
      differences.push(`输出字段 ${output.name} 已在新版本删除`);
    }
  }
  return differences;
}

/** 比较实际发布快照中的完整 Start schema，包括数组元素、嵌套对象及默认值。 */
function diffInputSchemas(
  previous: SchemaField[],
  latest: SchemaField[],
): string[] {
  const differences: string[] = [];
  compareSchemaFields(previous, latest, '', differences);
  return differences;
}

function compareSchemaFields(
  previous: SchemaField[],
  latest: SchemaField[],
  prefix: string,
  differences: string[],
): void {
  const latestByName = new Map(latest.map((field) => [field.name, field]));
  const previousNames = new Set(previous.map((field) => field.name));
  for (const field of previous) {
    const path = prefix ? `${prefix}.${field.name}` : field.name;
    const next = latestByName.get(field.name);
    if (!next) {
      differences.push(`输入字段 ${path} 已在新版本删除`);
      continue;
    }
    if (field.type !== next.type) {
      differences.push(
        `输入字段 ${path} 类型变化: ${field.type} → ${next.type}`,
      );
      continue;
    }
    if (allowsMissingInput(field) && !allowsMissingInput(next)) {
      differences.push(`输入字段 ${path} 由可省略变为必填且无默认值`);
    }
    if (field.type === 'array') {
      const previousItemType = field.itemType ?? 'string';
      const latestItemType = next.itemType ?? 'string';
      if (previousItemType !== latestItemType) {
        differences.push(
          `输入字段 ${path} 数组元素类型变化: ${previousItemType} → ${latestItemType}`,
        );
        continue;
      }
      if (previousItemType === 'object') {
        compareSchemaFields(
          field.fields ?? [],
          next.fields ?? [],
          `${path}[]`,
          differences,
        );
      }
    } else if (field.type === 'object') {
      compareSchemaFields(
        field.fields ?? [],
        next.fields ?? [],
        path,
        differences,
      );
    }
  }
  for (const field of latest) {
    if (
      previousNames.has(field.name) ||
      !field.required ||
      field.defaultValue !== undefined
    )
      continue;
    const path = prefix ? `${prefix}.${field.name}` : field.name;
    differences.push(`新增必填输入字段 ${path} 没有默认值`);
  }
}

function allowsMissingInput(field: SchemaField): boolean {
  return !field.required || field.defaultValue !== undefined;
}
