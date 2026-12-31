import { createHash } from 'node:crypto';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { and, desc, eq, gte, lt, lte } from 'drizzle-orm';
import { z } from 'zod';
import {
  jsonValueSchema,
  stableSerialize,
  type JsonValue,
} from '@workbench-workflow/contracts';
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
  cronMatches,
  parseCronExpression,
  previewSchedule,
} from './cron-schedule.js';

import {
  assertTriggerCompatible,
  eventConfigSchema,
  manualConfigSchema,
  webhookConfigSchema,
  scheduleConfigSchema,
} from '../workflows/trigger-compatibility.js';
import {
  isDeclarativeEventTriple,
  matchesEventFilter,
  PlatformEventsService,
} from '../integrations/workbench/platform-events.service.js';
import type { RedeemedPlatformEvent } from '../integrations/workbench/workbench.port.js';

const triggerIdSchema = z.string().uuid();

type ManualConfig = z.infer<typeof manualConfigSchema>;
type WebhookConfig = z.infer<typeof webhookConfigSchema>;
type ScheduleConfig = z.infer<typeof scheduleConfigSchema>;
type EventConfig = z.infer<typeof eventConfigSchema>;
type TriggerConfig = ManualConfig | WebhookConfig | ScheduleConfig | EventConfig;

const createTriggerSchema = z
  .object({
    name: z.string().min(1).max(200),
    type: z.enum(['manual', 'schedule', 'webhook', 'event']),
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

export function computeTriggersFingerprint(
  triggers: Array<{
    name: string;
    type: string;
    enabled: boolean;
    config: Record<string, unknown>;
  }>,
): string {
  const sorted = [...triggers]
    .map((t) => ({
      name: t.name,
      type: t.type,
      enabled: t.enabled,
      config: t.config,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return createHash('sha256').update(stableSerialize(sorted)).digest('hex');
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
  private readonly dispatchedEventTriggers = new Set<string>();

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly workflows: WorkflowsService,
    private readonly executions: ExecutionsService,
    @Optional() private readonly platformEvents?: PlatformEventsService,
  ) {}

  onModuleInit(): void {
    this.platformEvents?.registerBusinessEventDispatcher((event, inboxId) =>
      this.dispatchPlatformEvent(event, inboxId),
    );
    if (process.env.TRIGGERS_SCHEDULER_DISABLED === 'true') return;
    this.timer = setInterval(() => {
      void this.tickSchedules();
    }, 20_000);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async reconcileEventSubscription(
    sourceApp: string,
    eventKey: string,
    version: number,
    strict: boolean,
  ): Promise<void> {
    if (!this.platformEvents) return;
    try {
      await this.platformEvents.reconcileSubscription(
        sourceApp,
        eventKey,
        version,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `同步平台事件订阅失败 ${sourceApp}/${eventKey}@${version}: ${msg}`,
      );
      if (strict) {
        throw new BadGatewayException({
          code: 'EVENT_SUBSCRIPTION_SYNC_FAILED',
          message: `同步 Workbench 事件订阅失败（${sourceApp}/${eventKey}@${version}）：${msg}`,
        });
      }
    }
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
    const created = await this.db.transaction(async (tx) => {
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
    if (created.type === 'event') {
      const evCfg = eventConfigSchema.parse(created.config);
      try {
        await this.reconcileEventSubscription(
          evCfg.sourceApp,
          evCfg.eventKey,
          evCfg.version,
          true,
        );
      } catch (error) {
        await this.db
          .delete(workflowTriggers)
          .where(eq(workflowTriggers.id, created.id))
          .catch(() => {});
        throw error;
      }
    }
    return created;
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
    const updated = await this.db.transaction(async (tx) => {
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
    if (updated.type === 'event') {
      const prevCfg = eventConfigSchema.safeParse(existing.trigger.config);
      const nextCfg = eventConfigSchema.safeParse(updated.config);
      if (prevCfg.success) {
        await this.reconcileEventSubscription(
          prevCfg.data.sourceApp,
          prevCfg.data.eventKey,
          prevCfg.data.version,
          true,
        );
      }
      if (
        nextCfg.success &&
        (!prevCfg.success ||
          prevCfg.data.sourceApp !== nextCfg.data.sourceApp ||
          prevCfg.data.eventKey !== nextCfg.data.eventKey ||
          prevCfg.data.version !== nextCfg.data.version)
      ) {
        await this.reconcileEventSubscription(
          nextCfg.data.sourceApp,
          nextCfg.data.eventKey,
          nextCfg.data.version,
          true,
        );
      }
    }
    return updated;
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
    if (existing.trigger.type === 'event') {
      const evCfg = eventConfigSchema.safeParse(existing.trigger.config);
      if (evCfg.success) {
        await this.reconcileEventSubscription(
          evCfg.data.sourceApp,
          evCfg.data.eventKey,
          evCfg.data.version,
          false,
        );
      }
    }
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
      source?: WorkflowRunSource;
      from?: Date;
      to?: Date;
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
    if (params.source) {
      conditions.push(eq(triggerRecords.source, params.source));
    }
    if (params.from) {
      conditions.push(gte(triggerRecords.createdAt, params.from));
    }
    if (params.to) {
      conditions.push(lte(triggerRecords.createdAt, params.to));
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
        try {
          return cronMatches(
            parsed.data.cronExpression,
            now,
            parsed.data.zoneId,
          );
        } catch (error) {
          if (!(error instanceof BadRequestException)) throw error;
          this.logger.warn(`定时触发器 ${row.id} 无效：${error.message}`);
          return false;
        }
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
    if ((type === 'schedule' || type === 'event') && 'staticInput' in config) {
      const base: Record<string, JsonValue> = config.staticInput ?? {};
      if (!config.inputMapping) return type === 'event' ? { ...payload, ...base } : base;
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
            : type === 'event'
              ? eventConfigSchema.parse(rawConfig)
              : manualConfigSchema.parse(rawConfig);
    } catch (error) {
      throw new BadRequestException({
        code: 'INVALID_TRIGGER_CONFIG',
        message: `触发器配置不合法：${error instanceof Error ? error.message : String(error)}`,
      });
    }
    if (type === 'event') {
      const ev = config as EventConfig;
      if (isDeclarativeEventTriple(ev.sourceApp, ev.eventKey, ev.version)) {
        throw new BadRequestException({
          code: 'INVALID_TRIGGER_CONFIG',
          message:
            'Agent 终态事件（workbench/agent.run.*@1）由运行引擎声明式独占，不可作为工作流动态触发器',
        });
      }
    }
    if (type === 'schedule') {
      const scheduleConfig = config as ScheduleConfig;
      parseCronExpression(
        scheduleConfig.cronExpression,
        scheduleConfig.zoneId ?? 'UTC',
      );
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

  previewSchedule(body: unknown) {
    const parsed = z
      .object({
        cronExpression: z.string().trim().min(1).max(200),
        zoneId: z.string().trim().min(1).max(100).default('UTC'),
      })
      .strict()
      .safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_SCHEDULE_PREVIEW',
        message: '请提供 5 段 Cron 表达式和有效时区',
      });
    }
    return {
      cronExpression: parsed.data.cronExpression,
      zoneId: parsed.data.zoneId,
      occurrences: previewSchedule(
        parsed.data.cronExpression,
        parsed.data.zoneId,
      ),
    };
  }

  /**
   * 事务内按名称同步工作流触发器列表：
   * - 同名且新旧同为 webhook 时继承原密钥（避免脱敏回传丢失 secret）；
   * - 启用态触发器在事务内校验与当前正式快照的输入兼容性。
   */
  async syncWorkflowTriggersInTx(
    tx: Database,
    workflowId: string,
    desired: Array<{
      name: string;
      type: TriggerType;
      enabled: boolean;
      config: Record<string, JsonValue>;
    }>,
    options?: {
      expectedFingerprint?: string;
      applyLiveTriggerChanges?: boolean;
    },
  ): Promise<void> {
    const [wf] = await tx
      .select({
        publishedVersion: workflows.publishedVersion,
        publishedSnapshot: workflows.publishedSnapshot,
      })
      .from(workflows)
      .where(eq(workflows.id, workflowId))
      .for('update');
    if (!wf) throw new NotFoundException('工作流不存在');

    const existing = await tx
      .select()
      .from(workflowTriggers)
      .where(eq(workflowTriggers.workflowId, workflowId));

    if (
      options?.expectedFingerprint !== undefined &&
      computeTriggersFingerprint(existing) !== options.expectedFingerprint
    ) {
      throw new ConflictException({
        code: 'TRIGGER_CONFLICT',
        message:
          '触发器配置在编辑期间已被其他操作修改，请重新获取最新配置后再提交',
      });
    }

    const existingByName = new Map(existing.map((t) => [t.name, t]));
    const desiredNames = new Set(desired.map((t) => t.name));

    if (wf.publishedVersion !== null && !options?.applyLiveTriggerChanges) {
      const hasLiveImpact =
        existing.some((old) => !desiredNames.has(old.name) && old.enabled) ||
        desired.some((next) => {
          const match = existingByName.get(next.name);
          if (!match) return next.enabled;
          if (match.enabled !== next.enabled) return true;
          if (!match.enabled) return false;
          const effectiveConfig: Record<string, JsonValue> = { ...next.config };
          if (
            match.type === 'webhook' &&
            next.type === 'webhook' &&
            match.config &&
            typeof match.config === 'object' &&
            'secret' in match.config &&
            typeof match.config.secret === 'string' &&
            !('secret' in effectiveConfig && effectiveConfig.secret)
          ) {
            effectiveConfig.secret = match.config.secret;
          }
          return (
            match.type !== next.type ||
            stableSerialize(match.config) !== stableSerialize(effectiveConfig)
          );
        });
      if (hasLiveImpact) {
        throw new ConflictException({
          code: 'LIVE_TRIGGER_CONFIRMATION_REQUIRED',
          message:
            '检测到已启用的线上触发器变更，需先向用户确认后传入 applyLiveTriggerChanges=true 再提交',
        });
      }
    }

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
  private async dispatchPlatformEvent(
    event: Omit<RedeemedPlatformEvent, 'ack'>,
    inboxId: string,
  ): Promise<{ dispatchedRunIds: string[] }> {
    const rows = await this.db
      .select()
      .from(workflowTriggers)
      .where(
        and(
          eq(workflowTriggers.type, 'event'),
          eq(workflowTriggers.enabled, true),
        ),
      );
    const dispatchedRunIds: string[] = [];
    const payload: Record<string, JsonValue> = {
      ...event.data,
      _event: {
        eventId: event.eventId,
        deliveryId: event.deliveryId,
        subscriptionId: event.subscriptionId,
        sourceApp: event.sourceApp,
        eventKey: event.eventKey,
        version: event.version,
        occurredAt: event.occurredAt,
      },
    };
    for (const trigger of rows) {
      const parsed = eventConfigSchema.safeParse(trigger.config);
      if (!parsed.success) continue;
      if (
        parsed.data.sourceApp !== event.sourceApp ||
        parsed.data.eventKey !== event.eventKey ||
        parsed.data.version !== event.version
      ) {
        continue;
      }
      if (!matchesEventFilter(event.data, parsed.data.filter)) {
        continue;
      }
      const dedupeKey = `${inboxId}:${trigger.id}`;
      if (this.dispatchedEventTriggers.has(dedupeKey)) {
        continue;
      }
      const res = await this.fireTrigger(trigger, payload, 'event');
      this.dispatchedEventTriggers.add(dedupeKey);
      if (
        res &&
        typeof res === 'object' &&
        'runId' in res &&
        typeof res.runId === 'string'
      ) {
        dispatchedRunIds.push(res.runId);
      }
    }
    return { dispatchedRunIds };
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
      : type === 'event'
        ? eventConfigSchema.parse(raw)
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
