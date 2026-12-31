import { describe, expect, it, vi } from 'vitest';
import type { Response } from 'express';
import { EVENT_ACK } from '@basilos-ai/workbench-sdk';
import { EventReceiverController } from './event-receiver.controller.js';
import {
  PlatformEventsService,
  matchesEventFilter,
} from './platform-events.service.js';
import type { WorkbenchPlatformPort } from './workbench.port.js';

function createInboxDbMock() {
  const rows: Array<Record<string, unknown>> = [];
  let idSeq = 1;

  const db = {
    insert: vi.fn(() => ({
      values: vi.fn((val: Record<string, unknown>) => ({
        onConflictDoNothing: vi.fn(async () => {
          const dup = rows.some(
            (r) =>
              r.subscriptionId === val.subscriptionId &&
              r.eventId === val.eventId,
          );
          if (!dup) {
            rows.push({
              id: `inbox-${idSeq++}`,
              dispatchedRunIds: [],
              createdAt: new Date(),
              updatedAt: new Date(),
              ...val,
            });
          }
          return [];
        }),
      })),
    })),
    select: vi.fn((projection?: Record<string, unknown>) => ({
      from: vi.fn(() => ({
        where: vi.fn(() => {
          const orderResult = () => ({
            limit: vi.fn(async () => {
              if (projection && 'id' in projection) {
                return rows
                  .filter(
                    (r) => r.status === 'pending' || r.status === 'failed',
                  )
                  .map((r) => ({ id: r.id }));
              }
              return [];
            }),
          });
          return Object.assign(Promise.resolve([]), {
            orderBy: vi.fn(orderResult),
          });
        }),
        orderBy: vi.fn(() => ({
          limit: vi.fn(async () => rows),
        })),
      })),
    })),
    update: vi.fn(() => ({
      set: vi.fn((patch: Record<string, unknown>) => ({
        where: vi.fn(() => {
          const target = rows.find(
            (r) => r.status === 'pending' || r.status === 'failed',
          );
          return {
            returning: vi.fn(async () => {
              if (!target) return [];
              target.status = patch.status;
              target.attempts = Number(target.attempts ?? 0) + 1;
              return [{ ...target }];
            }),
            then: (resolve: (v: unknown) => void) => {
              const current = rows[0];
              if (current) Object.assign(current, patch);
              return Promise.resolve([]).then(resolve);
            },
          };
        }),
      })),
    })),
  };

  return { db, rows };
}

function createResponseMock() {
  const headers = new Map<string, string>();
  const res = {
    setHeader: vi.fn((k: string, v: string) => {
      headers.set(k.toLowerCase(), v);
    }),
  } as unknown as Response;
  return { res, headers };
}

describe('PlatformEventsService & EventReceiverController', () => {
  it('redeems ticket, inserts inbox once, and returns x-workbench-event-ack on duplicate delivery', async () => {
    const { db, rows } = createInboxDbMock();
    const redeemMock = vi
      .fn()
      .mockResolvedValueOnce({
        ack: '11111111-1111-4111-8111-111111111111',
        eventId: 'evt-100',
        deliveryId: 'del-1',
        subscriptionId: 'sub-1',
        sourceApp: 'workbench',
        eventKey: 'agent.run.completed',
        version: 1,
        occurredAt: '2026-12-30T08:30:00.123Z',
        data: { runId: 'run-999', agentId: 'a1', conversationId: 'c1' },
      })
      .mockResolvedValueOnce({
        ack: '22222222-2222-4222-8222-222222222222',
        eventId: 'evt-100',
        deliveryId: 'del-2',
        subscriptionId: 'sub-1',
        sourceApp: 'workbench',
        eventKey: 'agent.run.completed',
        version: 1,
        occurredAt: '2026-12-30T08:30:00.123Z',
        data: { runId: 'run-999', agentId: 'a1', conversationId: 'c1' },
      });

    const platform = {
      redeemPlatformEventTicket: redeemMock,
    } as unknown as WorkbenchPlatformPort;

    const service = new PlatformEventsService(db as never, platform);
    const controller = new EventReceiverController(service);

    const res1 = createResponseMock();
    await controller.receive({ ticket: 'ticket-1' }, res1.res);
    expect(res1.headers.get(EVENT_ACK)).toBe(
      '11111111-1111-4111-8111-111111111111',
    );
    expect(rows).toHaveLength(1);

    // Lost ack re-delivery with same (subscriptionId, eventId) must still return new ack and keep 1 inbox row
    const res2 = createResponseMock();
    await controller.receive({ ticket: 'ticket-2' }, res2.res);
    expect(res2.headers.get(EVENT_ACK)).toBe(
      '22222222-2222-4222-8222-222222222222',
    );
    expect(rows).toHaveLength(1);
  });

  it('throws 503 without ack on missing ticket, redeem error, or DB error', async () => {
    const { db } = createInboxDbMock();
    const platform = {
      redeemPlatformEventTicket: vi
        .fn()
        .mockRejectedValueOnce(new Error('invalid ticket'))
        .mockResolvedValueOnce({
          ack: '33333333-3333-4333-8333-333333333333',
          eventId: 'evt-db-fail',
          deliveryId: 'del-3',
          subscriptionId: 'sub-1',
          sourceApp: 'workbench',
          eventKey: 'agent.run.failed',
          version: 1,
          occurredAt: '2026-12-30T08:30:00.123Z',
          data: { runId: 'run-db-fail' },
        }),
    } as unknown as WorkbenchPlatformPort;

    const service = new PlatformEventsService(db as never, platform);
    const controller = new EventReceiverController(service);

    const resMissing = createResponseMock();
    await expect(controller.receive({}, resMissing.res)).rejects.toThrow();
    expect(resMissing.headers.has(EVENT_ACK)).toBe(false);

    const resRedeemErr = createResponseMock();
    await expect(
      controller.receive({ ticket: 'bad' }, resRedeemErr.res),
    ).rejects.toThrow();
    expect(resRedeemErr.headers.has(EVENT_ACK)).toBe(false);

    (db.insert as ReturnType<typeof vi.fn>).mockImplementationOnce(() => ({
      values: () => ({
        onConflictDoNothing: async () => {
          throw new Error('db down');
        },
      }),
    }));
    const resDbErr = createResponseMock();
    await expect(
      controller.receive({ ticket: 'ok-ticket' }, resDbErr.res),
    ).rejects.toThrow();
    expect(resDbErr.headers.has(EVENT_ACK)).toBe(false);
  });

  it('matchesEventFilter enforces strict types, exists, in, and missing fields', () => {
    expect(
      matchesEventFilter(
        { category: 'IT', amount: 123, active: true },
        [
          { field: 'category', op: 'eq', value: 'IT' },
          { field: 'amount', op: 'eq', value: 123 },
          { field: 'active', op: 'exists', value: true },
        ],
      ),
    ).toBe(true);

    // 123 !== "123"
    expect(
      matchesEventFilter({ amount: 123 }, [
        { field: 'amount', op: 'eq', value: '123' },
      ]),
    ).toBe(false);

    // missing field fails eq and in, passes exists: false
    expect(
      matchesEventFilter({}, [{ field: 'category', op: 'in', value: ['IT'] }]),
    ).toBe(false);
    expect(
      matchesEventFilter({}, [{ field: 'category', op: 'exists', value: false }]),
    ).toBe(true);
  });

  it('marks failed on dispatch error and succeeds on subsequent retry', async () => {
    const { db, rows } = createInboxDbMock();
    rows.push({
      id: 'inbox-retry-1',
      subscriptionId: 'sub-oa',
      eventId: 'evt-oa-1',
      deliveryId: 'del-oa-1',
      sourceApp: 'oa',
      eventKey: 'approval.approved',
      version: 1,
      occurredAt: new Date('2026-12-30T08:30:00.000Z'),
      payload: { approvalId: 'ap-1', category: 'IT' },
      status: 'pending',
      attempts: 0,
      nextRetryAt: null,
    });

    const service = new PlatformEventsService(
      db as never,
      {} as WorkbenchPlatformPort,
    );
    const dispatcher = vi
      .fn()
      .mockRejectedValueOnce(new Error('transient conductor error'))
      .mockResolvedValueOnce({ dispatchedRunIds: ['run-oa-1'] });
    service.registerBusinessEventDispatcher(dispatcher);

    await service.processInboxBatch();
    expect(rows[0].status).toBe('failed');
    expect(rows[0].attempts).toBe(1);

    // Make nextRetryAt due and retry
    rows[0].nextRetryAt = new Date(Date.now() - 1000);
    await service.processInboxBatch();
    expect(rows[0].status).toBe('processed');
    expect(rows[0].dispatchedRunIds).toEqual(['run-oa-1']);
  });

  it('wakes waitForAgentRunTerminal immediately when agent.run.completed arrives early', async () => {
    const { db } = createInboxDbMock();
    const platform = {
      redeemPlatformEventTicket: vi.fn().mockResolvedValue({
        ack: '44444444-4444-4444-8444-444444444444',
        eventId: 'evt-early',
        deliveryId: 'del-early',
        subscriptionId: 'sub-agent',
        sourceApp: 'workbench',
        eventKey: 'agent.run.completed',
        version: 1,
        occurredAt: '2026-12-30T08:30:00.123Z',
        data: { runId: 'run-early-1', agentId: 'a1', conversationId: 'c1' },
      }),
    } as unknown as WorkbenchPlatformPort;

    const service = new PlatformEventsService(db as never, platform);
    await service.handleIncomingTicket('ticket-early');

    const hit = await service.waitForAgentRunTerminal('run-early-1', 50);
    expect(hit).toBe(true);
  });

  it('skips subscribe and update when platform-managed admin subscription exists', async () => {
    const { db } = createInboxDbMock();
    const subscribePlatformEventV1 = vi.fn();
    const updatePlatformEventSubscription = vi.fn();
    const platform = {
      listPlatformEventSubscriptions: vi.fn().mockResolvedValue([
        {
          id: 'sub-admin-1',
          revision: '1',
          sourceApp: 'oa123456',
          eventKey: 'approval.approved',
          version: 1,
          enabled: true,
          paused: false,
          available: true,
          managedBy: 'admin',
        },
      ]),
      subscribePlatformEventV1,
      updatePlatformEventSubscription,
    } as unknown as WorkbenchPlatformPort;

    const service = new PlatformEventsService(db as never, platform);
    await service.reconcileSubscription('oa123456', 'approval.approved', 1);

    expect(subscribePlatformEventV1).not.toHaveBeenCalled();
    expect(updatePlatformEventSubscription).not.toHaveBeenCalled();
  });
});
