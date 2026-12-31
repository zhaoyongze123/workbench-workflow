import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { and, desc, eq, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { DATABASE, type Database } from '../../common/database/database.module.js';
import {
  platformEventInbox,
  workflowTriggers,
} from '../../common/database/schema.js';
import {
  WORKBENCH_PLATFORM_PORT,
  type PlatformEventFilter,
  type PlatformEventScalar,
  type RedeemedPlatformEvent,
  type WorkbenchPlatformPort,
} from './workbench.port.js';

export const DECLARATIVE_EVENT_SUBSCRIPTIONS = [
  { sourceApp: 'workbench', eventKey: 'agent.run.completed', version: 1 },
  { sourceApp: 'workbench', eventKey: 'agent.run.failed', version: 1 },
  { sourceApp: 'workbench', eventKey: 'agent.run.cancelled', version: 1 },
] as const;

const TERMINAL_EVENT_KEYS = new Set<string>([
  'agent.run.completed',
  'agent.run.failed',
  'agent.run.cancelled',
]);

const TERMINAL_CACHE_TTL_MS = 10 * 60 * 1000;
const TERMINAL_CACHE_MAX_ENTRIES = 5000;
const MAX_DELIVERY_ATTEMPTS = 5;
const INBOX_SWEEP_INTERVAL_MS = 3000;

export type BusinessEventDispatcher = (
  event: Omit<RedeemedPlatformEvent, 'ack'>,
  inboxId: string,
) => Promise<{ dispatchedRunIds: string[] }>;

export function isDeclarativeEventTriple(
  sourceApp: string,
  eventKey: string,
  version: number,
): boolean {
  return DECLARATIVE_EVENT_SUBSCRIPTIONS.some(
    (s) =>
      s.sourceApp === sourceApp &&
      s.eventKey === eventKey &&
      s.version === version,
  );
}

/**
 * 严格实现 Workbench 事件中心 v1 过滤语义：
 * - 最多 12 条条件，全部满足才匹配；
 * - eq/in 严格类型匹配（123 !== "123"），缺失字段返回 false；
 * - exists 使用 hasOwn 检查字段存在性是否等于布尔 value。
 */
export function matchesEventFilter(
  data: Record<string, PlatformEventScalar>,
  filter?: readonly PlatformEventFilter[] | null,
): boolean {
  if (!filter || filter.length === 0) return true;
  if (filter.length > 12) return false;
  for (const cond of filter) {
    const hasField = Object.prototype.hasOwnProperty.call(data, cond.field);
    if (cond.op === 'exists') {
      if (hasField !== cond.value) return false;
      continue;
    }
    if (!hasField) return false;
    const actual = data[cond.field];
    if (cond.op === 'eq') {
      if (actual !== cond.value) return false;
    } else if (cond.op === 'in') {
      if (!cond.value.some((candidate) => candidate === actual)) return false;
    } else {
      return false;
    }
  }
  return true;
}

@Injectable()
export class PlatformEventsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PlatformEventsService.name);
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private sweeping = false;
  private businessDispatcher: BusinessEventDispatcher | null = null;

  private readonly recentAgentTerminalEvents = new Map<
    string,
    { eventKey: string; occurredAt: string; arrivedAt: number }
  >();
  private readonly agentRunWaiters = new Map<string, Set<() => void>>();

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(WORKBENCH_PLATFORM_PORT)
    private readonly platform: WorkbenchPlatformPort,
  ) {}

  onModuleInit(): void {
    this.sweepTimer = setInterval(() => {
      void this.processInboxBatch().catch((err) => {
        this.logger.warn(
          `事件收件箱定时消费异常: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }, INBOX_SWEEP_INTERVAL_MS);
    this.sweepTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    for (const waiters of this.agentRunWaiters.values()) {
      for (const resolve of waiters) resolve();
    }
    this.agentRunWaiters.clear();
  }

  registerBusinessEventDispatcher(dispatcher: BusinessEventDispatcher): void {
    this.businessDispatcher = dispatcher;
  }

  /**
   * 接收 POST /_workbench/events 的一次性票据：
   * 1. 调用 redeem 兑换权威事件；
   * 2. 精确匹配内置处理器或已注册的 event 触发器三元组；
   * 3. 原子插入 platform_event_inbox（(subscriptionId, eventId) 去重）；
   * 4. 提交成功后异步触发消费并立即返回本次 ack。
   */
  async handleIncomingTicket(ticket: unknown): Promise<string> {
    if (typeof ticket !== 'string' || !ticket.trim() || ticket.length > 8192) {
      throw new Error('非法事件票据');
    }
    if (!this.platform.redeemPlatformEventTicket) {
      throw new Error('平台未实现 redeemPlatformEventTicket');
    }

    const redeemed = await this.platform.redeemPlatformEventTicket(ticket);
    const hasHandler = await this.hasRegisteredHandler(
      redeemed.sourceApp,
      redeemed.eventKey,
      redeemed.version,
    );
    if (!hasHandler) {
      throw new Error(
        `未注册的事件处理器: ${redeemed.sourceApp}/${redeemed.eventKey}@${redeemed.version}`,
      );
    }

    const occurredAtDate = new Date(redeemed.occurredAt);
    if (Number.isNaN(occurredAtDate.getTime())) {
      throw new Error(`非法事件时间: ${redeemed.occurredAt}`);
    }

    await this.db
      .insert(platformEventInbox)
      .values({
        subscriptionId: redeemed.subscriptionId,
        eventId: redeemed.eventId,
        deliveryId: redeemed.deliveryId,
        sourceApp: redeemed.sourceApp,
        eventKey: redeemed.eventKey,
        version: redeemed.version,
        occurredAt: occurredAtDate,
        payload: redeemed.data,
        status: 'pending',
        attempts: 0,
      })
      .onConflictDoNothing({
        target: [
          platformEventInbox.subscriptionId,
          platformEventInbox.eventId,
        ],
      });

    if (
      redeemed.sourceApp === 'workbench' &&
      TERMINAL_EVENT_KEYS.has(redeemed.eventKey) &&
      typeof redeemed.data.runId === 'string' &&
      redeemed.data.runId
    ) {
      this.recordAgentTerminalEvent(
        redeemed.data.runId,
        redeemed.eventKey,
        redeemed.occurredAt,
      );
    }

    void this.processInboxBatch().catch((err) => {
      this.logger.warn(
        `事件收件箱异步触发异常: ${err instanceof Error ? err.message : String(err)}`,
      );
    });

    return redeemed.ack;
  }

  /**
   * 等待指定 Agent runId 的终态推事件或最多等待 timeoutMs；
   * 支持事件早于本地关联记录到达。
   */
  waitForAgentRunTerminal(runId: string, timeoutMs: number): Promise<boolean> {
    this.pruneTerminalCache();
    if (this.recentAgentTerminalEvents.has(runId)) {
      return Promise.resolve(true);
    }
    if (timeoutMs <= 0) {
      return Promise.resolve(false);
    }
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (hit: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const set = this.agentRunWaiters.get(runId);
        if (set) {
          set.delete(onHit);
          if (set.size === 0) this.agentRunWaiters.delete(runId);
        }
        resolve(hit);
      };
      const onHit = () => done(true);
      const timer = setTimeout(() => done(false), timeoutMs);
      timer.unref?.();
      let set = this.agentRunWaiters.get(runId);
      if (!set) {
        set = new Set();
        this.agentRunWaiters.set(runId, set);
      }
      set.add(onHit);
    });
  }

  async listInboxRecords(limit = 50) {
    const safeLimit = Math.min(Math.max(1, limit), 200);
    return this.db
      .select()
      .from(platformEventInbox)
      .orderBy(desc(platformEventInbox.createdAt))
      .limit(safeLimit);
  }

  /**
   * 按当前启用的 event 触发器集合与 Workbench 平台动态订阅对账。
   * 声明式占用的 3 个 Agent 终态三元组禁止使用动态订阅。
   */
  async reconcileSubscription(
    sourceApp: string,
    eventKey: string,
    version: number,
  ): Promise<void> {
    if (isDeclarativeEventTriple(sourceApp, eventKey, version)) {
      return;
    }
    if (
      !this.platform.listPlatformEventSubscriptions ||
      !this.platform.subscribePlatformEventV1 ||
      !this.platform.updatePlatformEventSubscription
    ) {
      return;
    }

    let remoteSubs;
    try {
      remoteSubs = await this.platform.listPlatformEventSubscriptions();
    } catch (error) {
      this.logger.warn(
        `读取平台事件订阅列表失败（跳过对账）: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return;
    }

    const rows = await this.db
      .select()
      .from(workflowTriggers)
      .where(
        and(
          eq(workflowTriggers.type, 'event'),
          eq(workflowTriggers.enabled, true),
        ),
      );

    const matchingEnabled = rows.filter((row) => {
      const cfg = row.config as Record<string, unknown>;
      return (
        cfg.sourceApp === sourceApp &&
        cfg.eventKey === eventKey &&
        cfg.version === version
      );
    });

    const platformManaged = remoteSubs.find(
      (sub) =>
        (sub.managedBy === 'contract' || sub.managedBy === 'admin') &&
        sub.sourceApp === sourceApp &&
        sub.eventKey === eventKey &&
        sub.version === version,
    );
    if (platformManaged) {
      return;
    }

    const remoteMatch = remoteSubs.find(
      (sub) =>
        sub.managedBy !== 'contract' &&
        sub.managedBy !== 'admin' &&
        sub.sourceApp === sourceApp &&
        sub.eventKey === eventKey &&
        sub.version === version,
    );

    if (matchingEnabled.length > 0) {
      const desiredFilter =
        matchingEnabled.length === 1 &&
        Array.isArray(
          (matchingEnabled[0].config as Record<string, unknown>).filter,
        )
          ? ((matchingEnabled[0].config as Record<string, unknown>)
              .filter as PlatformEventFilter[])
          : [];

      if (!remoteMatch) {
        await this.platform.subscribePlatformEventV1({
          sourceApp,
          eventKey,
          version,
          ...(desiredFilter.length > 0 ? { filter: desiredFilter } : {}),
        });
      } else if (
        !remoteMatch.enabled ||
        JSON.stringify(remoteMatch.filter ?? []) !==
          JSON.stringify(desiredFilter)
      ) {
        await this.platform.updatePlatformEventSubscription({
          id: remoteMatch.id,
          revision: remoteMatch.revision,
          enabled: true,
          filter: desiredFilter,
        });
      }
      return;
    }

    if (remoteMatch && remoteMatch.enabled) {
      await this.platform.updatePlatformEventSubscription({
        id: remoteMatch.id,
        revision: remoteMatch.revision,
        enabled: false,
      });
    }
  }

  async processInboxBatch(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const now = new Date();
      const candidates = await this.db
        .select({ id: platformEventInbox.id })
        .from(platformEventInbox)
        .where(
          or(
            eq(platformEventInbox.status, 'pending'),
            and(
              eq(platformEventInbox.status, 'failed'),
              lt(platformEventInbox.attempts, MAX_DELIVERY_ATTEMPTS),
              or(
                isNull(platformEventInbox.nextRetryAt),
                lte(platformEventInbox.nextRetryAt, now),
              ),
            ),
          ),
        )
        .orderBy(platformEventInbox.createdAt)
        .limit(20);

      for (const candidate of candidates) {
        await this.processSingleInboxRow(candidate.id);
      }
    } finally {
      this.sweeping = false;
    }
  }

  private async processSingleInboxRow(inboxId: string): Promise<void> {
    const [claimed] = await this.db
      .update(platformEventInbox)
      .set({
        status: 'processing',
        attempts: sql`${platformEventInbox.attempts} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(platformEventInbox.id, inboxId),
          inArray(platformEventInbox.status, ['pending', 'failed']),
        ),
      )
      .returning();

    if (!claimed) return;

    try {
      let dispatchedRunIds: string[] = [];
      if (
        isDeclarativeEventTriple(
          claimed.sourceApp,
          claimed.eventKey,
          claimed.version,
        )
      ) {
        const runId = claimed.payload.runId;
        if (typeof runId === 'string' && runId) {
          this.recordAgentTerminalEvent(
            runId,
            claimed.eventKey,
            claimed.occurredAt.toISOString(),
          );
        }
      } else if (this.businessDispatcher) {
        const res = await this.businessDispatcher(
          {
            eventId: claimed.eventId,
            deliveryId: claimed.deliveryId,
            subscriptionId: claimed.subscriptionId,
            sourceApp: claimed.sourceApp,
            eventKey: claimed.eventKey,
            version: claimed.version,
            occurredAt: claimed.occurredAt.toISOString(),
            data: claimed.payload,
          },
          claimed.id,
        );
        dispatchedRunIds = res.dispatchedRunIds;
      }

      await this.db
        .update(platformEventInbox)
        .set({
          status: 'processed',
          dispatchedRunIds,
          lastError: null,
          nextRetryAt: null,
          processedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(platformEventInbox.id, claimed.id));
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const backoffMs = 5_000 * 2 ** Math.max(0, claimed.attempts - 1);
      await this.db
        .update(platformEventInbox)
        .set({
          status: 'failed',
          lastError: msg.slice(0, 1000),
          nextRetryAt: new Date(Date.now() + backoffMs),
          updatedAt: new Date(),
        })
        .where(eq(platformEventInbox.id, claimed.id));
    }
  }

  private async hasRegisteredHandler(
    sourceApp: string,
    eventKey: string,
    version: number,
  ): Promise<boolean> {
    if (isDeclarativeEventTriple(sourceApp, eventKey, version)) {
      return true;
    }
    const rows = await this.db
      .select({ config: workflowTriggers.config })
      .from(workflowTriggers)
      .where(eq(workflowTriggers.type, 'event'));
    return rows.some((row) => {
      const cfg = row.config as Record<string, unknown>;
      return (
        cfg.sourceApp === sourceApp &&
        cfg.eventKey === eventKey &&
        cfg.version === version
      );
    });
  }

  private recordAgentTerminalEvent(
    runId: string,
    eventKey: string,
    occurredAt: string,
  ): void {
    this.pruneTerminalCache();
    this.recentAgentTerminalEvents.set(runId, {
      eventKey,
      occurredAt,
      arrivedAt: Date.now(),
    });
    const waiters = this.agentRunWaiters.get(runId);
    if (waiters) {
      for (const resolve of [...waiters]) {
        resolve();
      }
    }
  }

  private pruneTerminalCache(): void {
    const now = Date.now();
    for (const [key, entry] of this.recentAgentTerminalEvents.entries()) {
      if (now - entry.arrivedAt > TERMINAL_CACHE_TTL_MS) {
        this.recentAgentTerminalEvents.delete(key);
      }
    }
    while (this.recentAgentTerminalEvents.size > TERMINAL_CACHE_MAX_ENTRIES) {
      const firstKey = this.recentAgentTerminalEvents.keys().next().value;
      if (!firstKey) break;
      this.recentAgentTerminalEvents.delete(firstKey);
    }
  }
}
