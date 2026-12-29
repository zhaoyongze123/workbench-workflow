import { createHash } from 'node:crypto';
import {
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { stableSerialize } from '@workbench-workflow/contracts';
import { and, eq, lt } from 'drizzle-orm';
import { DATABASE, type Database } from '../common/database/database.module.js';
import {
  axIdempotencyRecords,
  triggerRecords,
} from '../common/database/schema.js';
import type { AxResponse } from './ax-envelope.js';

const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface UnknownOutcomeMeta {
  code?: string;
  message?: string;
  recordId?: string;
}

/**
 * 面向 AX 写操作的数据库级并发安全幂等服务：
 * - 绑定 (ownerUserId, action, idempotencyKey) 与请求指纹 requestHash；
 * - 明确区分“确定未产生副作用”与“执行结果未知（如 CONDUCTOR_START_UNKNOWN 或回写失败）”；
 * - 对结果未知的键禁止盲目删除占位，支持基于 trigger_records 对账后再决定放行或回放。
 */
@Injectable()
export class AxIdempotencyService {
  private readonly logger = new Logger(AxIdempotencyService.name);

  constructor(@Inject(DATABASE) private readonly db: Database) {}

  isDefinitelyUnsentError(error: unknown): boolean {
    if (error instanceof HttpException) {
      const status = error.getStatus();
      if (status >= 400 && status < 500) {
        return true;
      }
      const meta = this.extractErrorMeta(error);
      if (
        meta.code === 'CONDUCTOR_START_FAILED' ||
        meta.code === 'CONCURRENT_RUN_REJECTED'
      ) {
        return true;
      }
    }
    return false;
  }

  extractErrorMeta(error: unknown): UnknownOutcomeMeta {
    if (error instanceof HttpException) {
      const resp = error.getResponse();
      if (resp && typeof resp === 'object') {
        const obj = resp as Record<string, unknown>;
        return {
          ...(typeof obj.code === 'string' ? { code: obj.code } : {}),
          ...(typeof obj.message === 'string' ? { message: obj.message } : {}),
          ...(typeof obj.recordId === 'string' ? { recordId: obj.recordId } : {}),
        };
      }
      return { message: error.message };
    }
    if (error instanceof Error) {
      return { message: error.message };
    }
    return { message: String(error) };
  }

  async run<T extends AxResponse<Record<string, unknown>>>(params: {
    ownerUserId?: string;
    action: string;
    idempotencyKey: string;
    requestPayload: unknown;
    handler: () => Promise<T>;
  }): Promise<T> {
    const owner = params.ownerUserId ?? 'anonymous';
    const requestHash = createHash('sha256')
      .update(stableSerialize(params.requestPayload))
      .digest('hex');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + IDEMPOTENCY_TTL_MS);

    let claimed = await this.tryClaim(
      owner,
      params.action,
      params.idempotencyKey,
      requestHash,
      expiresAt,
    );

    if (!claimed) {
      const [existing] = await this.db
        .select()
        .from(axIdempotencyRecords)
        .where(
          and(
            eq(axIdempotencyRecords.ownerUserId, owner),
            eq(axIdempotencyRecords.action, params.action),
            eq(axIdempotencyRecords.idempotencyKey, params.idempotencyKey),
          ),
        )
        .limit(1);

      if (!existing) {
        claimed = await this.tryClaim(
          owner,
          params.action,
          params.idempotencyKey,
          requestHash,
          expiresAt,
        );
        if (!claimed) {
          throw new ConflictException({
            code: 'IDEMPOTENCY_IN_PROGRESS',
            message: '相同 idempotencyKey 的请求正在处理中，请稍后重试或查询结果',
          });
        }
      } else if (existing.status === 'unknown') {
        // 无论是否过期，unknown 状态必须先对账，严禁直接删除并二次派发
        if (existing.requestHash !== requestHash) {
          throw new ConflictException({
            code: 'IDEMPOTENCY_CONFLICT',
            message:
              '相同 idempotencyKey 不能用于不同的工作流或请求参数，请更换新的 idempotencyKey',
          });
        }
        const reconciled = await this.reconcileUnknown<T>(
          owner,
          params.action,
          params.idempotencyKey,
          existing.responseJson,
        );
        if (reconciled.kind === 'replay_result') {
          return reconciled.result;
        }
        if (reconciled.kind === 'allow_retry') {
          await this.db
            .delete(axIdempotencyRecords)
            .where(
              and(
                eq(axIdempotencyRecords.ownerUserId, owner),
                eq(axIdempotencyRecords.action, params.action),
                eq(axIdempotencyRecords.idempotencyKey, params.idempotencyKey),
                eq(axIdempotencyRecords.status, 'unknown'),
              ),
            );
          claimed = await this.tryClaim(
            owner,
            params.action,
            params.idempotencyKey,
            requestHash,
            expiresAt,
          );
          if (!claimed) {
            throw new ConflictException({
              code: 'IDEMPOTENCY_IN_PROGRESS',
              message: '相同 idempotencyKey 的请求正在处理中，请稍后重试或查询结果',
            });
          }
        } else {
          throw new ConflictException({
            code: 'IDEMPOTENCY_OUTCOME_UNKNOWN',
            message:
              '上次使用该幂等键的请求执行结果尚待核对，已阻止重复派发；请先查询运行或触发记录确认结果。',
            ...(reconciled.recordId ? { recordId: reconciled.recordId } : {}),
          });
        }
      } else if (existing.status === 'processing') {
        if (existing.requestHash !== requestHash) {
          throw new ConflictException({
            code: 'IDEMPOTENCY_CONFLICT',
            message:
              '相同 idempotencyKey 不能用于不同的工作流或请求参数，请更换新的 idempotencyKey',
          });
        }
        if (existing.expiresAt < now) {
          // processing 超时后执行结果未知，严禁删除占位，防止并发二次派发
          throw new ConflictException({
            code: 'IDEMPOTENCY_OUTCOME_UNKNOWN',
            message:
              '上次使用该幂等键的请求处理已超时且执行结果未知，已阻止重复派发；请先核对运行或触发记录。',
          });
        }
        throw new ConflictException({
          code: 'IDEMPOTENCY_IN_PROGRESS',
          message: '相同 idempotencyKey 的请求正在处理中，请稍后重试或查询结果',
        });
      } else if (existing.status === 'completed' && existing.expiresAt < now) {
        // 仅允许已完成的记录按 TTL 清理，并在清理后严格校验占位是否抢占成功
        await this.db
          .delete(axIdempotencyRecords)
          .where(
            and(
              eq(axIdempotencyRecords.ownerUserId, owner),
              eq(axIdempotencyRecords.action, params.action),
              eq(axIdempotencyRecords.idempotencyKey, params.idempotencyKey),
              lt(axIdempotencyRecords.expiresAt, now),
              eq(axIdempotencyRecords.status, 'completed'),
            ),
          );
        claimed = await this.tryClaim(
          owner,
          params.action,
          params.idempotencyKey,
          requestHash,
          expiresAt,
        );
        if (!claimed) {
          throw new ConflictException({
            code: 'IDEMPOTENCY_IN_PROGRESS',
            message: '相同 idempotencyKey 的请求正在处理中，请稍后重试或查询结果',
          });
        }
      } else {
        if (existing.requestHash !== requestHash) {
          throw new ConflictException({
            code: 'IDEMPOTENCY_CONFLICT',
            message:
              '相同 idempotencyKey 不能用于不同的工作流或请求参数，请更换新的 idempotencyKey',
          });
        }

        if (existing.status === 'completed' && existing.responseJson) {
          return existing.responseJson as unknown as T;
        }

        throw new ConflictException({
          code: 'IDEMPOTENCY_IN_PROGRESS',
          message: '相同 idempotencyKey 的请求正在处理中，请稍后重试或查询结果',
        });
      }
    }

    if (!claimed) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_IN_PROGRESS',
        message: '未能取得幂等执行占位，请稍后重试',
      });
    }

    // 阶段 A：执行业务操作
    let result: T;
    try {
      result = await params.handler();
    } catch (error) {
      if (this.isDefinitelyUnsentError(error)) {
        await this.db
          .delete(axIdempotencyRecords)
          .where(
            and(
              eq(axIdempotencyRecords.ownerUserId, owner),
              eq(axIdempotencyRecords.action, params.action),
              eq(axIdempotencyRecords.idempotencyKey, params.idempotencyKey),
              eq(axIdempotencyRecords.status, 'processing'),
            ),
          )
          .catch(() => {});
      } else {
        const meta = this.extractErrorMeta(error);
        await this.db
          .update(axIdempotencyRecords)
          .set({
            status: 'unknown',
            responseJson: meta as unknown as Record<string, unknown>,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(axIdempotencyRecords.ownerUserId, owner),
              eq(axIdempotencyRecords.action, params.action),
              eq(axIdempotencyRecords.idempotencyKey, params.idempotencyKey),
              eq(axIdempotencyRecords.status, 'processing'),
            ),
          )
          .catch(() => {});
      }
      throw error;
    }

    // 阶段 B：业务已成功，回写幂等结果（失败绝不删除记录，防止二次派发）
    try {
      await this.db
        .update(axIdempotencyRecords)
        .set({
          status: 'completed',
          responseJson: result as unknown as Record<string, unknown>,
          expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(axIdempotencyRecords.ownerUserId, owner),
            eq(axIdempotencyRecords.action, params.action),
            eq(axIdempotencyRecords.idempotencyKey, params.idempotencyKey),
          ),
        );
    } catch (persistError) {
      this.logger.warn(
        `幂等结果回写失败 action=${params.action} key=${params.idempotencyKey}: ${
          persistError instanceof Error ? persistError.message : String(persistError)
        }`,
      );
      await this.db
        .update(axIdempotencyRecords)
        .set({
          status: 'unknown',
          responseJson: {
            code: 'IDEMPOTENCY_PERSIST_FAILED',
            message: '业务已执行但幂等结果落库失败',
          },
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(axIdempotencyRecords.ownerUserId, owner),
            eq(axIdempotencyRecords.action, params.action),
            eq(axIdempotencyRecords.idempotencyKey, params.idempotencyKey),
          ),
        )
        .catch(() => {});
    }

    return result;
  }

  private async tryClaim(
    ownerUserId: string,
    action: string,
    idempotencyKey: string,
    requestHash: string,
    expiresAt: Date,
  ) {
    const [claimed] = await this.db
      .insert(axIdempotencyRecords)
      .values({
        ownerUserId,
        action,
        idempotencyKey,
        requestHash,
        status: 'processing',
        responseJson: null,
        expiresAt,
      })
      .onConflictDoNothing()
      .returning();
    return claimed;
  }

  private async reconcileUnknown<T extends AxResponse<Record<string, unknown>>>(
    ownerUserId: string,
    action: string,
    idempotencyKey: string,
    responseJson: Record<string, unknown> | null,
  ): Promise<
    | { kind: 'replay_result'; result: T }
    | { kind: 'allow_retry' }
    | { kind: 'block'; recordId?: string }
  > {
    const recordId =
      responseJson && typeof responseJson.recordId === 'string'
        ? responseJson.recordId
        : undefined;
    if (!recordId || !UUID_RE.test(recordId)) {
      return { kind: 'block', recordId };
    }

    const [ticket] = await this.db
      .select()
      .from(triggerRecords)
      .where(eq(triggerRecords.id, recordId))
      .limit(1);

    if (!ticket) {
      return { kind: 'block', recordId };
    }

    if (ticket.status === 'accepted' && ticket.runId) {
      const reconciled: AxResponse<Record<string, unknown>> = {
        ok: true,
        summary: `已核对到原请求已受理并启动运行，runId=${ticket.runId}（已阻止重复派发）。`,
        data: {
          runId: ticket.runId,
          workflowId: ticket.workflowId,
          workflowVersion: ticket.workflowVersion,
          status: 'RUNNING',
          reconciledFromUnknown: true,
          executionUrl: `/executions?runId=${ticket.runId}`,
        },
        nextSteps: [
          {
            action: 'workflow.run.inspect',
            reason: '查看本次运行的摘要、失败原因或生成产物',
            suggestedInput: { runId: ticket.runId, view: 'summary' },
          },
        ],
      };

      await this.db
        .update(axIdempotencyRecords)
        .set({
          status: 'completed',
          responseJson: reconciled as unknown as Record<string, unknown>,
          expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(axIdempotencyRecords.ownerUserId, ownerUserId),
            eq(axIdempotencyRecords.action, action),
            eq(axIdempotencyRecords.idempotencyKey, idempotencyKey),
          ),
        )
        .catch(() => {});

      return { kind: 'replay_result', result: reconciled as unknown as T };
    }

    if (ticket.status === 'rejected') {
      return { kind: 'allow_retry' };
    }

    return { kind: 'block', recordId };
  }
}
