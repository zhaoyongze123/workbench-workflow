import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { and, desc, eq, lt } from 'drizzle-orm';
import { z } from 'zod';
import { jsonValueSchema, type JsonValue } from '@workbench-workflow/contracts';
import { DATABASE, type Database } from '../common/database/database.module.js';
import {
  triggerRecords,
  triggerScheduleSlots,
  workflowTriggers,
  workflows,
  type TriggerInputMapping,
  type TriggerType,
  type WorkflowRunSource,
} from '../common/database/schema.js';
import { ExecutionsService } from '../executions/executions.service.js';
import type { WorkbenchUserIdentity } from '../integrations/workbench/workbench.port.js';
import { WorkflowsService } from '../workflows/workflows.service.js';

import {
  assertTriggerCompatible,
  manualConfigSchema,
  webhookConfigSchema,
  scheduleConfigSchema,
} from '../workflows/trigger-compatibility.js';

const triggerIdSchema = z.string().uuid();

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
    expectedVersion: z.number().int().positive().optional(),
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
  status: typeof triggerRecords.$inferSelect.status;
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
  private readonly logger = new Logger(TriggersService.name);
  private timer?: NodeJS.Timeout;
  private ticking = false;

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
    const config = this.validateConfig(parsed.data.type, parsed.data.config);
    return this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(workflows)
        .where(eq(workflows.id, workflow.id))
        .for('update');
      if (!locked) throw new NotFoundException('工作流不存在');
      if (parsed.data.enabled)
        assertTriggerCompatible(
          parsed.data.type,
          config,
          locked.publishedSnapshot,
        );
      const [row] = await tx
        .insert(workflowTriggers)
        .values({
          workflowId: locked.id,
          ...parsed.data,
          config,
        })
        .returning();
      return { ...row, workflowName: locked.name };
    });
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
    return this.db.transaction(async (tx) => {
      const [workflow] = await tx
        .select()
        .from(workflows)
        .where(eq(workflows.id, existing.trigger.workflowId))
        .for('update');
      const [trigger] = await tx
        .select()
        .from(workflowTriggers)
        .where(eq(workflowTriggers.id, existing.trigger.id))
        .for('update');
      if (!workflow || !trigger) throw new NotFoundException('触发器不存在');
      const enabled = parsed.data.enabled ?? trigger.enabled;
      const config =
        parsed.data.config || enabled
          ? this.validateConfig(
              trigger.type,
              parsed.data.config ?? trigger.config,
            )
          : trigger.config;
      if (enabled)
        assertTriggerCompatible(
          trigger.type,
          config,
          workflow.publishedSnapshot,
        );
      const [row] = await tx
        .update(workflowTriggers)
        .set({ ...parsed.data, config, enabled, updatedAt: new Date() })
        .where(eq(workflowTriggers.id, trigger.id))
        .returning();
      return { ...row, workflowName: workflow.name };
    });
  }

  async setEnabled(
    triggerId: string,
    enabled: boolean,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<TriggerView> {
    return this.update(triggerId, { enabled }, currentUser);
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
    const existing = await this.requireTrigger(triggerId, currentUser);
    const parsed = fireTriggerSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_TRIGGER_INPUT',
        message: '触发输入必须是 JSON 对象',
      });
    }
    return this.fireTrigger(
      existing.trigger,
      parsed.data.input,
      'trigger',
      undefined,
      parsed.data.expectedVersion,
    );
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
      existing.trigger,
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
    trigger: typeof workflowTriggers.$inferSelect,
    payload: Record<string, JsonValue>,
    source: WorkflowRunSource,
    slotMinute?: number,
    expectedVersion?: number,
  ) {
    let input = payload;
    let mappingError: string | undefined;
    try {
      input = this.applyInputMapping(trigger.type, trigger.config, payload);
    } catch (error) {
      mappingError = error instanceof Error ? error.message : '输入映射失败';
    }
    return this.executions.startRun(
      trigger.workflowId,
      { input, expectedVersion },
      {
        source,
        triggerId: trigger.id,
        triggerUpdatedAt: trigger.updatedAt,
        slotMinute,
        mappingError,
      },
    );
  }

  private async tickSchedules(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = new Date();
      const minute = Math.floor(now.getTime() / 60000);
      const rows = await this.db
        .select()
        .from(workflowTriggers)
        .where(
          and(
            eq(workflowTriggers.type, 'schedule'),
            eq(workflowTriggers.enabled, true),
          ),
        );
      const due = rows.filter((row) => {
        const parsed = scheduleConfigSchema.safeParse(row.config);
        if (!parsed.success) {
          this.logger.warn(`定时触发器配置无效 ${row.id}`);
          return false;
        }
        return cronMatches(parsed.data.cronExpression, now, parsed.data.zoneId);
      });
      for (let i = 0; i < due.length; i += 5) {
        await Promise.all(
          due.slice(i, i + 5).map(async (trigger) => {
            try {
              await this.fireTrigger(trigger, {}, 'schedule', minute);
            } catch (error) {
              const response =
                error instanceof BadRequestException
                  ? error.getResponse()
                  : null;
              if (
                response &&
                typeof response === 'object' &&
                'code' in response &&
                response.code === 'SCHEDULE_ALREADY_CLAIMED'
              )
                return;
              this.logger.warn(
                `定时触发未完成，触发器 ${trigger.id}，计划分钟 ${minute}`,
              );
            }
          }),
        );
      }
      await this.db
        .delete(triggerScheduleSlots)
        .where(lt(triggerScheduleSlots.slotMinute, minute - 1440));
    } catch {
      this.logger.error('定时触发扫描失败，请检查数据库与触发器配置');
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
              message:
                '定时触发没有运行时 payload，inputMapping 只能使用 literal',
            });
          }
        }
      }
    }
    return config;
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
      throw new Error(
        `输入映射字段 ${targetKey} 引用的路径 ${entry.path} 不存在`,
      );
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

function parseCronField(field: string, min: number, max: number): CronField {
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

function cronMatches(expression: string, date: Date, zoneId: string): boolean {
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
  const weekdayValue = [
    'Sun',
    'Mon',
    'Tue',
    'Wed',
    'Thu',
    'Fri',
    'Sat',
  ].indexOf(parts.weekday ?? '');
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
