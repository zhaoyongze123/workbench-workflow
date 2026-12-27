import {
  BadGatewayException,
  BadRequestException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { and, eq, inArray, isNull, lt } from 'drizzle-orm';
import {
  toConductorWorkflowName,
  validateStartInput,
  type JsonValue,
} from '@workbench-workflow/contracts';
import type { Database } from '../common/database/database.module.js';
import {
  triggerRecords,
  triggerScheduleSlots,
  workflowRuns,
  workflowVersions,
  workflowTriggers,
  workflows,
  type PublishedWorkflowSnapshot,
} from '../common/database/schema.js';
import {
  ConductorAdapter,
  ConductorRequestError,
} from '../integrations/conductor/conductor.adapter.js';
import {
  hasOutstandingProductionRun,
  refreshStatuses,
} from './execution-status.js';
import { mapWithConcurrency, type StartRunMeta } from './execution-types.js';
import { resolveRunBusinessIdentifier } from './business-identifier.js';

type Ticket = typeof triggerRecords.$inferSelect;
type Input = Record<string, JsonValue>;
type Version = { version: number; snapshot: PublishedWorkflowSnapshot };

function definitelyUnsent(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return (
    cause instanceof Error &&
    'code' in cause &&
    ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(String(cause.code))
  );
}

/** 只负责启动资格与回执。流程的调度、运行状态、任务重试始终由 Conductor 管理。 */
export class ExecutionAdmission {
  private readonly logger = new Logger(ExecutionAdmission.name);
  constructor(
    private readonly db: Database,
    private readonly conductor: ConductorAdapter,
  ) {}

  async start(
    original: typeof workflows.$inferSelect,
    input: Input,
    meta: StartRunMeta,
    expectedVersion?: number,
    pinned?: Version,
  ) {
    const source = meta.source ?? (pinned ? 'capability' : 'manual');
    const triggerId = meta.triggerId ?? null;
    // 网络查询放在事务外。刷新期间新增的记录尚未确认终态，锁内仍会拒绝并发。
    if (original.concurrencyPolicy === 'reject') {
      await refreshStatuses(
        this.db,
        this.conductor,
        and(
          eq(workflowRuns.workflowId, original.id),
          eq(workflowRuns.kind, 'production'),
        ),
      );
    }
    const result = await this.db.transaction(async (tx) => {
      const [workflow] = await tx
        .select()
        .from(workflows)
        .where(eq(workflows.id, original.id))
        .for('update');
      if (!workflow || workflow.ownerUserId !== original.ownerUserId)
        throw new NotFoundException('工作流不存在');
      const workflowId = workflow.id;
      const workflowVersion = pinned?.version ?? workflow.publishedVersion;
      const snapshot = pinned?.snapshot ?? workflow.publishedSnapshot;
      const base = {
        workflowId,
        workflowVersion,
        triggerId,
        source,
        slotMinute: meta.slotMinute,
        input,
      };
      const reject = async (code: string, message: string) => {
        await tx.insert(triggerRecords).values({
          ...base,
          status: 'rejected',
          reason: `${code}: ${message}`.slice(0, 1000),
        });
        return { error: { code, message } };
      };
      if (triggerId) {
        const [trigger] = await tx
          .select()
          .from(workflowTriggers)
          .where(
            and(
              eq(workflowTriggers.id, triggerId),
              eq(workflowTriggers.workflowId, workflowId),
            ),
          )
          .for('share');
        if (!trigger) throw new NotFoundException('触发器不存在');
        if (meta.slotMinute !== undefined) {
          // 槽位、资格、输入、版本在同一事务提交。重复调度不新增审计或派发。
          const [slot] = await tx
            .insert(triggerScheduleSlots)
            .values({ triggerId, slotMinute: meta.slotMinute })
            .onConflictDoNothing()
            .returning();
          if (!slot)
            return {
              error: {
                code: 'SCHEDULE_ALREADY_CLAIMED',
                message: '本分钟已处理',
              },
            };
        }
        if (!trigger.enabled) return reject('TRIGGER_DISABLED', '触发器已停用');
        if (
          meta.triggerUpdatedAt &&
          trigger.updatedAt.getTime() !== meta.triggerUpdatedAt.getTime()
        ) {
          return reject('TRIGGER_CHANGED', '触发器配置已变更，请重新触发');
        }
        if (meta.mappingError)
          return reject('TRIGGER_INPUT_MAPPING_FAILED', meta.mappingError);
      }
      if (!workflowVersion || !snapshot)
        return reject('WORKFLOW_NOT_PUBLISHED', '工作流尚未发布');
      if (!workflow.enabled)
        return reject('WORKFLOW_DISABLED', '工作流已停用，请先启用后再运行');
      if (
        expectedVersion !== undefined &&
        expectedVersion !== workflowVersion
      ) {
        return reject(
          'PUBLISHED_VERSION_CHANGED',
          '正式版本已变更，请刷新后核对输入并重新运行',
        );
      }
      const start = snapshot.canvas.nodes.find((node) => node.kind === 'start');
      const config = start && snapshot.business.nodes[start.id];
      if (config?.kind !== 'start')
        return reject(
          'INVALID_PUBLISHED_SNAPSHOT',
          '已发布快照缺少 Start 输入定义',
        );
      const validation = validateStartInput(input, config.inputSchema);
      if (!validation.ok)
        return reject('INVALID_START_INPUT', validation.message);
      if (
        workflow.concurrencyPolicy === 'reject' &&
        (await hasOutstandingProductionRun(tx, workflowId))
      ) {
        return reject(
          'CONCURRENT_RUN_REJECTED',
          '工作流存在进行中或状态待确认的运行，当前策略拒绝并发',
        );
      }
      const [ticket] = await tx
        .insert(triggerRecords)
        .values({
          ...base,
          status: 'pending',
          input: validation.value,
        })
        .returning();
      return { ticket, snapshot };
    });
    // 业务拒绝在审计提交后才抛出，没有异步解锁期间的悬空 rejection。
    if (result.error) throw new BadRequestException(result.error);
    return this.dispatch(result.ticket, result.snapshot);
  }

  private async dispatch(ticket: Ticket, snapshot?: PublishedWorkflowSnapshot) {
    // 即使进程在提交后退出，也只有成功标记首次派发的实例可以发出请求。
    const [claimed] = await this.db
      .update(triggerRecords)
      .set({ dispatchStartedAt: new Date(), checkedAt: new Date() })
      .where(
        and(
          eq(triggerRecords.id, ticket.id),
          eq(triggerRecords.status, 'pending'),
          isNull(triggerRecords.dispatchStartedAt),
        ),
      )
      .returning();
    if (!claimed || !claimed.workflowVersion || !claimed.input) {
      throw new BadGatewayException('运行正在核对，请勿重复提交');
    }
    const name = toConductorWorkflowName(ticket.workflowId);
    let received = false;
    try {
      let id: string;
      try {
        id = await this.conductor.startWorkflow(
          name,
          claimed.workflowVersion,
          claimed.input,
          ticket.id,
        );
      } catch (error) {
        if (ticket.source !== 'schedule' || !definitelyUnsent(error))
          throw error;
        // 仅在确认 TCP 连接未建立时允许定时任务补发一次。
        id = await this.conductor.startWorkflow(
          name,
          claimed.workflowVersion,
          claimed.input,
          ticket.id,
        );
      }
      received = true;
      return await this.accept(ticket.id, id, snapshot);
    } catch (error) {
      const refused =
        !received &&
        (definitelyUnsent(error) ||
          (error instanceof ConductorRequestError &&
            [400, 401, 403, 404, 422].includes(error.status)));
      const code = refused
        ? 'CONDUCTOR_START_FAILED'
        : 'CONDUCTOR_START_UNKNOWN';
      const message = refused
        ? '引擎未接收运行请求'
        : '启动结果待核对，请勿重复提交';
      await this.db
        .update(triggerRecords)
        .set({
          status: refused ? 'rejected' : 'unknown',
          reason: `${code}: ${message}`,
          checkedAt: new Date(),
        })
        .where(
          and(
            eq(triggerRecords.id, ticket.id),
            eq(triggerRecords.status, 'pending'),
          ),
        );
      throw new BadGatewayException({ code, message, recordId: ticket.id });
    }
  }

  private async accept(
    recordId: string,
    conductorWorkflowId: string,
    snapshot?: PublishedWorkflowSnapshot,
  ) {
    return this.db.transaction(async (tx) => {
      const [ticket] = await tx
        .select()
        .from(triggerRecords)
        .where(eq(triggerRecords.id, recordId))
        .for('update');
      if (
        !ticket?.workflowVersion ||
        !ticket.input ||
        ticket.status === 'rejected'
      )
        throw new Error('缺少有效的受理记录');
      const {
        workflowId,
        workflowVersion,
        source,
        triggerId,
        input,
        createdAt,
      } = ticket;
      const runId = ticket.runId ?? ticket.id;
      if (!ticket.runId) {
        // 正常派发沿用受理时已锁定的快照。只有进程恢复后才按受理版本读取定义。
        if (!snapshot) {
          const [version] = await tx
            .select({ snapshot: workflowVersions.snapshot })
            .from(workflowVersions)
            .where(
              and(
                eq(workflowVersions.workflowId, workflowId),
                eq(workflowVersions.version, workflowVersion),
              ),
            )
            .limit(1);
          snapshot = version?.snapshot;
        }
        await tx.insert(workflowRuns).values({
          id: runId,
          workflowId,
          workflowVersion,
          source,
          triggerId,
          input,
          businessIdentifier: resolveRunBusinessIdentifier(
            snapshot?.canvas,
            snapshot?.business,
            input,
          ),
          conductorWorkflowId,
          createdAt,
        });
        await tx
          .update(triggerRecords)
          .set({ status: 'accepted', runId, reason: null })
          .where(eq(triggerRecords.id, recordId));
      }
      return {
        runId,
        workflowId,
        workflowVersion,
        conductorWorkflowId,
        source,
      };
    });
  }

  async reconcile() {
    // 按上次核对时间轮转，暂时查不到的请求不能长期挤占整批名额。
    const rows = await this.db
      .select()
      .from(triggerRecords)
      .where(
        and(
          inArray(triggerRecords.status, ['pending', 'unknown']),
          lt(triggerRecords.checkedAt, new Date(Date.now() - 60000)),
        ),
      )
      .orderBy(triggerRecords.checkedAt)
      .limit(25);
    await mapWithConcurrency(rows, 5, async (ticket) => {
      try {
        if (!ticket.dispatchStartedAt) {
          await this.dispatch(ticket);
          return;
        }
        await this.db
          .update(triggerRecords)
          .set({
            checkedAt: new Date(),
            status: 'unknown',
            reason: '启动回执待核对，请勿重复提交',
          })
          .where(
            and(
              eq(triggerRecords.id, ticket.id),
              inArray(triggerRecords.status, ['pending', 'unknown']),
            ),
          );
        const id = await this.conductor.findCorrelatedWorkflow(
          toConductorWorkflowName(ticket.workflowId),
          ticket.id,
        );
        if (id) await this.accept(ticket.id, id);
      } catch {
        this.logger.warn(`运行派发核对未完成，记录 ${ticket.id}`);
      }
    });
  }
}
