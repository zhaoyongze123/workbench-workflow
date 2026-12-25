import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  jsonValueSchema,
  validateStartInput,
  type JsonValue,
} from '@workbench-workflow/contracts';
import { DATABASE, type Database } from '../common/database/database.module.js';
import {
  triggerRecords,
  workflowTriggers,
  workflows,
  type TriggerInputMapping,
  type TriggerType,
  type WorkflowRunSource,
} from '../common/database/schema.js';
import { ExecutionsService } from '../executions/executions.service.js';
import type { WorkbenchUserIdentity } from '../integrations/workbench/workbench.port.js';
import { WorkflowsService } from '../workflows/workflows.service.js';

const triggerIdSchema = z.string().uuid();

const inputMappingSchema = z.record(
  z.string().min(1),
  z.discriminatedUnion('source', [
    z.object({ source: z.literal('payload'), path: z.string().min(1) }).strict(),
    z.object({ source: z.literal('literal'), value: jsonValueSchema }).strict(),
  ]),
);

const manualConfigSchema = z
  .object({
    inputMapping: inputMappingSchema.optional(),
  })
  .strict();

const webhookConfigSchema = z
  .object({
    inputMapping: inputMappingSchema.optional(),
    secret: z.string().min(8).optional(),
  })
  .strict();

const scheduleConfigSchema = z
  .object({
    cronExpression: z.string().min(1),
    zoneId: z.string().min(1).default('UTC'),
    inputMapping: inputMappingSchema.optional(),
    staticInput: z.record(z.string(), jsonValueSchema).default({}),
  })
  .strict();

type ManualConfig = z.infer<typeof manualConfigSchema>;
type WebhookConfig = z.infer<typeof webhookConfigSchema>;
type ScheduleConfig = z.infer<typeof scheduleConfigSchema>;
type TriggerConfig = ManualConfig | WebhookConfig | ScheduleConfig;

const createTriggerSchema = z
  .object({
    name: z.string().min(1).max(200),
    type: z.enum(['manual', 'schedule', 'webhook']),
    config: z.record(z.string(), jsonValueSchema).default({}),
    enabled: z.boolean().default(true),
  })
  .strict();

const updateTriggerSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    config: z.record(z.string(), jsonValueSchema).optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

const fireTriggerSchema = z
  .object({
    input: z.record(z.string(), jsonValueSchema).default({}),
  })
  .strict();

export interface TriggerView {
  id: string;
  workflowId: string;
  workflowName: string | null;
  name: string;
  type: TriggerType;
  config: Record<string, JsonValue>;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface TriggerRecordView {
  id: string;
  workflowId: string;
  workflowName: string | null;
  triggerId: string | null;
  triggerName: string | null;
  runId: string | null;
  source: WorkflowRunSource;
  status: 'accepted' | 'rejected';
  reason: string | null;
  input: Record<string, JsonValue> | null;
  createdAt: Date;
}

/**
 * 触发器模块：管理手动、定时（进程内轻量调度循环，仅调用 Conductor 启动运行）、Webhook 触发器。
 * 触发记录如实记录受理/拒绝原因；定时与 Webhook 均走同一套运行启动与并发策略校验。
 */
@Injectable()
export class TriggersService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private ticking = false;
  private readonly firedMinutes = new Map<string, string>();

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly workflows: WorkflowsService,
    private readonly executions: ExecutionsService,
  ) {}

  onModuleInit(): void {
    if (process.env.TRIGGERS_SCHEDULER_DISABLED === 'true') return;
    this.timer = setInterval(() => {
      void this.tickSchedules();
    }, 20_000);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async listGlobal(
    workflowId?: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<TriggerView[]> {
    const conditions = [];
    if (workflowId) {
      conditions.push(
        eq(workflowTriggers.workflowId, this.parseWorkflowId(workflowId)),
      );
    }
    if (currentUser) {
      conditions.push(eq(workflows.ownerUserId, currentUser.userId));
    }
    const rows = await this.db
      .select({ trigger: workflowTriggers, workflowName: workflows.name })
      .from(workflowTriggers)
      .innerJoin(workflows, eq(workflowTriggers.workflowId, workflows.id))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(workflowTriggers.updatedAt));
    return rows.map((row) => ({
      ...row.trigger,
      workflowName: row.workflowName,
    }));
  }

  async listForWorkflow(
    workflowId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<TriggerView[]> {
    const workflow = await this.workflows.requireRow(workflowId, currentUser);
    const rows = await this.db
      .select()
      .from(workflowTriggers)
      .where(eq(workflowTriggers.workflowId, workflow.id))
      .orderBy(desc(workflowTriggers.updatedAt));
    return rows.map((row) => ({ ...row, workflowName: workflow.name }));
  }

  async create(
    workflowId: string,
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<TriggerView> {
    const workflow = await this.workflows.requireRow(workflowId, currentUser);
    const parsed = createTriggerSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_TRIGGER',
        message: '触发器配置不合法',
        issues: parsed.error.issues.map(
          (issue) => `${issue.path.join('.')}: ${issue.message}`,
        ),
      });
    }
    const config = this.validateConfig(
      parsed.data.type,
      parsed.data.config,
      workflow,
    );
    const [row] = await this.db
      .insert(workflowTriggers)
      .values({
        workflowId: workflow.id,
        name: parsed.data.name,
        type: parsed.data.type,
        config: config as unknown as Record<string, JsonValue>,
        enabled: parsed.data.enabled,
      })
      .returning();
    return { ...row, workflowName: workflow.name };
  }

  async update(
    triggerId: string,
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<TriggerView> {
    const existing = await this.requireTrigger(triggerId, currentUser);
    const parsed = updateTriggerSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_TRIGGER',
        message: '触发器配置不合法',
        issues: parsed.error.issues.map(
          (issue) => `${issue.path.join('.')}: ${issue.message}`,
        ),
      });
    }
    const workflow = await this.workflows.requireRow(
      existing.trigger.workflowId,
      currentUser,
    );
    const config =
      parsed.data.config !== undefined
        ? this.validateConfig(existing.trigger.type, parsed.data.config, workflow)
        : existing.trigger.config;
    const [row] = await this.db
      .update(workflowTriggers)
      .set({
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.config !== undefined
          ? { config: config as unknown as Record<string, JsonValue> }
          : {}),
        ...(parsed.data.enabled !== undefined
          ? { enabled: parsed.data.enabled }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(workflowTriggers.id, existing.trigger.id))
      .returning();
    return { ...row, workflowName: workflow.name };
  }

  async setEnabled(
    triggerId: string,
    enabled: boolean,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<TriggerView> {
    const existing = await this.requireTrigger(triggerId, currentUser);
    const [row] = await this.db
      .update(workflowTriggers)
      .set({ enabled, updatedAt: new Date() })
      .where(eq(workflowTriggers.id, existing.trigger.id))
      .returning();
    return { ...row, workflowName: existing.workflowName };
  }

  async remove(
    triggerId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<void> {
    const existing = await this.requireTrigger(triggerId, currentUser);
    await this.db
      .delete(workflowTriggers)
      .where(eq(workflowTriggers.id, existing.trigger.id));
  }

  /** 手动触发入口：请求体要求 { input: {...} }，按触发器输入映射后启动真实运行 */
  async fireFromApi(
    triggerId: string,
    body: unknown,
    currentUser?: WorkbenchUserIdentity,
  ) {
    await this.requireTrigger(triggerId, currentUser);
    const parsed = fireTriggerSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_TRIGGER_INPUT',
        message: '触发输入必须是 JSON 对象',
      });
    }
    return this.fireTrigger(triggerId, parsed.data.input, 'trigger');
  }

  /** Webhook 触发入口：校验密钥后以原始 payload 作为输入映射来源 */
  async receiveWebhook(
    triggerId: string,
    payload: unknown,
    secretHeader?: string,
  ) {
    const existing = await this.requireTrigger(triggerId);
    if (existing.trigger.type !== 'webhook') {
      throw new BadRequestException({
        code: 'TRIGGER_TYPE_MISMATCH',
        message: '该触发器不是 Webhook 类型',
      });
    }
    const config = webhookConfigSchema.parse(existing.trigger.config);
    if (config.secret && config.secret !== secretHeader) {
      throw new UnauthorizedException({
        code: 'WEBHOOK_SECRET_INVALID',
        message: 'Webhook 密钥校验失败',
      });
    }
    if (
      payload === null ||
      typeof payload !== 'object' ||
      Array.isArray(payload)
    ) {
      throw new BadRequestException({
        code: 'INVALID_TRIGGER_INPUT',
        message: 'Webhook 请求体必须是 JSON 对象',
      });
    }
    return this.fireTrigger(
      triggerId,
      payload as Record<string, JsonValue>,
      'webhook',
    );
  }

  async listRecords(
    params: {
      workflowId?: string;
      triggerId?: string;
      limit?: number;
    } = {},
    currentUser?: WorkbenchUserIdentity,
  ): Promise<TriggerRecordView[]> {
    const limit = Math.min(Math.max(params.limit ?? 50, 1), 200);
    const conditions = [];
    if (params.workflowId) {
      conditions.push(
        eq(triggerRecords.workflowId, this.parseWorkflowId(params.workflowId)),
      );
    }
    if (params.triggerId) {
      conditions.push(
        eq(triggerRecords.triggerId, this.parseTriggerId(params.triggerId)),
      );
    }
    if (currentUser) {
      conditions.push(eq(workflows.ownerUserId, currentUser.userId));
    }
    const rows = await this.db
      .select({
        record: triggerRecords,
        workflowName: workflows.name,
        triggerName: workflowTriggers.name,
      })
      .from(triggerRecords)
      .leftJoin(workflows, eq(triggerRecords.workflowId, workflows.id))
      .leftJoin(
        workflowTriggers,
        eq(triggerRecords.triggerId, workflowTriggers.id),
      )
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(triggerRecords.createdAt))
      .limit(limit);
    return rows.map((row) => ({
      ...row.record,
      workflowName: row.workflowName ?? null,
      triggerName: row.triggerName ?? null,
    }));
  }

  private async fireTrigger(
    triggerId: string,
    payload: Record<string, JsonValue>,
    source: WorkflowRunSource,
  ) {
    const existing = await this.requireTrigger(triggerId);
    const workflow = await this.workflows.requireRow(
      existing.trigger.workflowId,
    );
    if (!existing.trigger.enabled) {
      await this.recordRejected(
        workflow.id,
        existing.trigger.id,
        source,
        'TRIGGER_DISABLED: 触发器已停用',
        payload,
      );
      throw new BadRequestException({
        code: 'TRIGGER_DISABLED',
        message: '触发器已停用，请先启用',
      });
    }
    let input: Record<string, JsonValue>;
    try {
      input = this.applyInputMapping(
        existing.trigger.type,
        existing.trigger.config,
        payload,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.recordRejected(
        workflow.id,
        existing.trigger.id,
        source,
        `TRIGGER_INPUT_MAPPING_FAILED: ${message}`,
        payload,
      );
      throw new BadRequestException({
        code: 'TRIGGER_INPUT_MAPPING_FAILED',
        message,
      });
    }
    return this.executions.startRun(
      workflow.id,
      { input },
      { source, triggerId: existing.trigger.id },
    );
  }

  /** 定时调度循环：每分钟按 cron + 时区匹配一次，避免同一分钟重复触发 */
  private async tickSchedules(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const rows = await this.db
        .select()
        .from(workflowTriggers)
        .where(
          and(
            eq(workflowTriggers.type, 'schedule'),
            eq(workflowTriggers.enabled, true),
          ),
        );
      const now = new Date();
      const currentMinute = Math.floor(now.getTime() / 60000);
      const activeIds = new Set<string>();
      const dueTriggerIds: string[] = [];

      for (const row of rows) {
        activeIds.add(row.id);
        let config: ScheduleConfig;
        try {
          config = scheduleConfigSchema.parse(row.config);
        } catch {
          continue;
        }
        const minuteKey = `${row.id}:${currentMinute}`;
        if (this.firedMinutes.get(row.id) === minuteKey) continue;
        if (
          !cronMatches(config.cronExpression, now, config.zoneId ?? 'UTC')
        ) {
          continue;
        }
        this.firedMinutes.set(row.id, minuteKey);
        dueTriggerIds.push(row.id);
      }

      // 分批并发触发，避免某一个慢工作流阻塞后续全部定时任务
      const batchSize = 5;
      for (let i = 0; i < dueTriggerIds.length; i += batchSize) {
        const batch = dueTriggerIds.slice(i, i + batchSize);
        await Promise.allSettled(
          batch.map((triggerId) => this.fireTrigger(triggerId, {}, 'schedule')),
        );
      }

      // 清理已删除/停用或过期分钟的记录，彻底消除 firedMinutes 内存泄漏
      const currentSuffix = `:${currentMinute}`;
      for (const [triggerId, key] of this.firedMinutes.entries()) {
        if (!activeIds.has(triggerId) || !key.endsWith(currentSuffix)) {
          this.firedMinutes.delete(triggerId);
        }
      }
    } catch {
      // 数据库暂不可用时等待下一轮调度
    } finally {
      this.ticking = false;
    }
  }

  private applyInputMapping(
    type: TriggerType,
    rawConfig: Record<string, JsonValue>,
    payload: Record<string, JsonValue>,
  ): Record<string, JsonValue> {
    const config = parseTriggerConfig(type, rawConfig);
    if (type === 'schedule' && 'staticInput' in config) {
      const base: Record<string, JsonValue> = config.staticInput ?? {};
      if (!config.inputMapping) return base;
      return {
        ...base,
        ...resolveInputMapping(config.inputMapping, payload),
      };
    }
    if (!config.inputMapping) return payload;
    return resolveInputMapping(config.inputMapping, payload);
  }

  private validateConfig(
    type: TriggerType,
    rawConfig: Record<string, JsonValue>,
    workflow: Awaited<ReturnType<WorkflowsService['requireRow']>>,
  ): TriggerConfig {
    let config: TriggerConfig;
    try {
      config =
        type === 'schedule'
          ? scheduleConfigSchema.parse(rawConfig)
          : type === 'webhook'
            ? webhookConfigSchema.parse(rawConfig)
            : manualConfigSchema.parse(rawConfig);
    } catch (error) {
      throw new BadRequestException({
        code: 'INVALID_TRIGGER_CONFIG',
        message: `触发器配置不合法：${error instanceof Error ? error.message : String(error)}`,
      });
    }
    if (type === 'schedule') {
      const scheduleConfig = config as ScheduleConfig;
      validateCronExpression(scheduleConfig.cronExpression);
      validateTimeZone(scheduleConfig.zoneId ?? 'UTC');
      if (scheduleConfig.inputMapping) {
        for (const entry of Object.values(scheduleConfig.inputMapping)) {
          if (entry.source === 'payload') {
            throw new BadRequestException({
              code: 'INVALID_TRIGGER_CONFIG',
              message: '定时触发没有运行时 payload，inputMapping 只能使用 literal',
            });
          }
        }
      }
    }
    this.checkWorkflowInputCompatibility(type, config, workflow);
    return config;
  }

  /** 触发器映射目标字段必须存在于开始节点输入定义，定时触发还需产出完整合法输入 */
  private checkWorkflowInputCompatibility(
    type: TriggerType,
    config: TriggerConfig,
    workflow: Awaited<ReturnType<WorkflowsService['requireRow']>>,
  ): void {
    const snapshot = workflow.publishedSnapshot;
    if (!snapshot) return;
    const startNode = snapshot.canvas.nodes.find((node) => node.kind === 'start');
    const startConfig = startNode
      ? snapshot.business.nodes[startNode.id]
      : undefined;
    if (!startConfig || startConfig.kind !== 'start') return;
    const schemaNames = new Set(startConfig.inputSchema.map((field) => field.name));
    const mapping = 'inputMapping' in config ? config.inputMapping : undefined;
    const keys = new Set([
      ...Object.keys(mapping ?? {}),
      ...(type === 'schedule' && 'staticInput' in config
        ? Object.keys(config.staticInput ?? {})
        : []),
    ]);
    const unknownKeys = [...keys].filter((key) => !schemaNames.has(key));
    if (unknownKeys.length > 0) {
      throw new BadRequestException({
        code: 'TRIGGER_INPUT_INCOMPATIBLE',
        message: `触发器输入映射包含开始节点未声明字段: ${unknownKeys.join(', ')}`,
      });
    }
    if (type === 'schedule' && 'staticInput' in config) {
      const sample: Record<string, JsonValue> = { ...(config.staticInput ?? {}) };
      if (mapping) {
        for (const [key, entry] of Object.entries(mapping)) {
          if (entry.source === 'literal') sample[key] = entry.value;
        }
      }
      const validation = validateStartInput(sample, startConfig.inputSchema);
      if (!validation.ok) {
        throw new BadRequestException({
          code: 'TRIGGER_INPUT_INCOMPATIBLE',
          message: `定时触发静态输入不满足开始节点输入约束：${validation.message}`,
        });
      }
    }
  }

  private async recordRejected(
    workflowId: string,
    triggerId: string,
    source: WorkflowRunSource,
    reason: string,
    input: Record<string, JsonValue> | null,
  ): Promise<void> {
    try {
      await this.db.insert(triggerRecords).values({
        workflowId,
        triggerId,
        source,
        status: 'rejected',
        reason: reason.slice(0, 1000),
        input,
      });
    } catch {
      // 触发记录失败不覆盖主要错误
    }
  }

  private async requireTrigger(
    triggerId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<{
    trigger: typeof workflowTriggers.$inferSelect;
    workflowName: string | null;
  }> {
    const id = this.parseTriggerId(triggerId);
    const [row] = await this.db
      .select({
        trigger: workflowTriggers,
        workflowName: workflows.name,
        ownerUserId: workflows.ownerUserId,
      })
      .from(workflowTriggers)
      .innerJoin(workflows, eq(workflowTriggers.workflowId, workflows.id))
      .where(eq(workflowTriggers.id, id))
      .limit(1);
    if (!row) {
      throw new NotFoundException(`触发器不存在: ${triggerId}`);
    }
    if (currentUser && row.ownerUserId !== currentUser.userId) {
      throw new ForbiddenException({
        code: 'WORKFLOW_FORBIDDEN',
        message: '无权访问其他用户的触发器资源',
      });
    }
    return { trigger: row.trigger, workflowName: row.workflowName };
  }

  private parseWorkflowId(id: string): string {
    const parsed = z.string().uuid().safeParse(id);
    if (!parsed.success) throw new BadRequestException('无效的工作流 ID');
    return parsed.data;
  }

  private parseTriggerId(id: string): string {
    const parsed = triggerIdSchema.safeParse(id);
    if (!parsed.success) throw new BadRequestException('无效的触发器 ID');
    return parsed.data;
  }
}

function parseTriggerConfig(
  type: TriggerType,
  raw: Record<string, JsonValue>,
): TriggerConfig {
  return type === 'schedule'
    ? scheduleConfigSchema.parse(raw)
    : type === 'webhook'
      ? webhookConfigSchema.parse(raw)
      : manualConfigSchema.parse(raw);
}

function resolveInputMapping(
  mapping: TriggerInputMapping,
  payload: Record<string, JsonValue>,
): Record<string, JsonValue> {
  const result: Record<string, JsonValue> = {};
  for (const [targetKey, entry] of Object.entries(mapping)) {
    if (entry.source === 'literal') {
      result[targetKey] = entry.value;
      continue;
    }
    const value = readPath(payload, entry.path);
    if (value === undefined) {
      throw new Error(`输入映射字段 ${targetKey} 引用的路径 ${entry.path} 不存在`);
    }
    result[targetKey] = value;
  }
  return result;
}

function readPath(
  payload: Record<string, JsonValue>,
  path: string,
): JsonValue | undefined {
  let current: JsonValue = payload;
  for (const segment of path.split('.')) {
    if (
      current === null ||
      typeof current !== 'object' ||
      Array.isArray(current) ||
      !(segment in current)
    ) {
      return undefined;
    }
    current = (current as Record<string, JsonValue>)[segment];
  }
  return current;
}

interface CronField {
  values: Set<number>;
  wildcard: boolean;
}

function parseCronField(
  field: string,
  min: number,
  max: number,
): CronField {
  const values = new Set<number>();
  let wildcard = false;
  for (const part of field.split(',')) {
    const [rangePart, stepPart] = part.split('/');
    const step = stepPart ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step <= 0) {
      throw new BadRequestException({
        code: 'INVALID_CRON_EXPRESSION',
        message: `Cron 步长不合法: ${field}`,
      });
    }
    let start: number;
    let end: number;
    if (rangePart === '*') {
      start = min;
      end = max;
      if (!stepPart) wildcard = true;
    } else if (rangePart.includes('-')) {
      const [startText, endText] = rangePart.split('-');
      start = Number(startText);
      end = Number(endText);
    } else {
      start = Number(rangePart);
      end = Number(rangePart);
    }
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < min ||
      end > max ||
      start > end
    ) {
      throw new BadRequestException({
        code: 'INVALID_CRON_EXPRESSION',
        message: `Cron 字段超出范围: ${part}`,
      });
    }
    for (let value = start; value <= end; value += step) {
      values.add(value);
    }
  }
  if (values.size === 0) {
    throw new BadRequestException({
      code: 'INVALID_CRON_EXPRESSION',
      message: `Cron 字段为空: ${field}`,
    });
  }
  return { values, wildcard };
}

function validateCronExpression(expression: string): void {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new BadRequestException({
      code: 'INVALID_CRON_EXPRESSION',
      message: 'Cron 表达式必须是 5 段：分 时 日 月 周',
    });
  }
  parseCronField(fields[0], 0, 59);
  parseCronField(fields[1], 0, 23);
  parseCronField(fields[2], 1, 31);
  parseCronField(fields[3], 1, 12);
  parseCronField(fields[4], 0, 7);
}

function validateTimeZone(zoneId: string): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zoneId }).format(new Date());
  } catch {
    throw new BadRequestException({
      code: 'INVALID_TIME_ZONE',
      message: `无效的时区: ${zoneId}`,
    });
  }
}

interface ParsedCron {
  minute: CronField;
  hour: CronField;
  day: CronField;
  month: CronField;
  weekday: CronField;
}

const MAX_CRON_CACHE = 512;
const MAX_FORMATTER_CACHE = 128;
const parsedCronCache = new Map<string, ParsedCron | null>();
const dateFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getParsedCron(expression: string): ParsedCron | null {
  const key = expression.trim();
  if (parsedCronCache.has(key)) {
    return parsedCronCache.get(key) ?? null;
  }
  const fields = key.split(/\s+/);
  let parsed: ParsedCron | null = null;
  if (fields.length === 5) {
    try {
      parsed = {
        minute: parseCronField(fields[0], 0, 59),
        hour: parseCronField(fields[1], 0, 23),
        day: parseCronField(fields[2], 1, 31),
        month: parseCronField(fields[3], 1, 12),
        weekday: parseCronField(fields[4], 0, 7),
      };
    } catch {
      parsed = null;
    }
  }
  if (parsedCronCache.size >= MAX_CRON_CACHE) {
    const oldest = parsedCronCache.keys().next().value;
    if (oldest !== undefined) parsedCronCache.delete(oldest);
  }
  parsedCronCache.set(key, parsed);
  return parsed;
}

function getZoneFormatter(zoneId: string): Intl.DateTimeFormat {
  const existing = dateFormatterCache.get(zoneId);
  if (existing) return existing;
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: zoneId,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  });
  if (dateFormatterCache.size >= MAX_FORMATTER_CACHE) {
    const oldest = dateFormatterCache.keys().next().value;
    if (oldest !== undefined) dateFormatterCache.delete(oldest);
  }
  dateFormatterCache.set(zoneId, formatter);
  return formatter;
}

function cronMatches(
  expression: string,
  date: Date,
  zoneId: string,
): boolean {
  const parsed = getParsedCron(expression);
  if (!parsed) return false;
  const { minute, hour, day, month, weekday } = parsed;
  const formatter = getZoneFormatter(zoneId);
  const parts = Object.fromEntries(
    formatter
      .formatToParts(date)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value]),
  );
  const minuteValue = Number(parts.minute);
  const hourValue = Number(parts.hour);
  const dayValue = Number(parts.day);
  const monthValue = Number(parts.month);
  const weekdayValue = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(
    parts.weekday ?? '',
  );
  if (
    !minute.values.has(minuteValue) ||
    !hour.values.has(hourValue) ||
    !month.values.has(monthValue)
  ) {
    return false;
  }
  const weekdayMatches =
    weekday.values.has(weekdayValue) ||
    (weekdayValue === 0 && weekday.values.has(7));
  if (!day.wildcard && !weekday.wildcard) {
    return day.values.has(dayValue) || weekdayMatches;
  }
  if (!day.wildcard) return day.values.has(dayValue);
  if (!weekday.wildcard) return weekdayMatches;
  return true;
}
