import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as schema from '../src/common/database/schema.js';
import { AgentReferencesService } from '../src/agents/agent-references.service.js';
import { CapabilitiesService } from '../src/capabilities/capabilities.service.js';
import { DashboardService } from '../src/dashboard/dashboard.service.js';
import { ExecutionControlService } from '../src/executions/execution-control.service.js';
import { ExecutionHumanTasksService } from '../src/executions/execution-human-tasks.service.js';
import { ExecutionProjectionService } from '../src/executions/execution-projection.service.js';
import { ExecutionsService } from '../src/executions/executions.service.js';
import {
  ConductorRequestError,
  type ConductorAdapter,
} from '../src/integrations/conductor/conductor.adapter.js';
import { TriggersService } from '../src/triggers/triggers.service.js';
import { WorkflowsService } from '../src/workflows/workflows.service.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const url = process.env.WORKFLOW_TEST_DATABASE_URL;
const {
  workflows,
  workflowVersions,
  workflowTriggers,
  workflowCapabilities,
  triggerRecords,
  workflowRuns,
} = schema;
const draft = {
  canvas: {
    nodes: ['start', 'agent', 'end'].map((id, i) => ({
      id,
      kind: id,
      label: id,
      position: { x: 200 * i, y: 0 },
    })),
    edges: [
      { id: 'a', source: 'start', target: 'agent' },
      { id: 'b', source: 'agent', target: 'end' },
    ],
  },
  business: {
    nodes: {
      start: {
        kind: 'start',
        inputSchema: [
          { name: 'ids', type: 'array', itemType: 'number', required: true },
          { name: 'caseNumber', type: 'string' },
        ],
        businessIdentifierField: 'caseNumber',
      },
      agent: {
        kind: 'agent',
        agentCode: 'test',
        instruction: '处理',
        outputSchema: [],
      },
      end: { kind: 'end', outputs: [] },
    },
  },
};
const input = { ids: [1], caseNumber: 'CASE-42' };
const incorrect = { ids: ['1'] };

describe.skipIf(!url)('运行一致性（独立 PostgreSQL）', () => {
  // 不使用应用的 DATABASE_URL。只有显式指定空测试库时，才写入本套用例的工作流。
  const client = postgres(url ?? 'postgres://localhost/unused', {
    max: 6,
    connect_timeout: 5,
  });
  const db = drizzle(client, { schema });
  const ids: string[] = [];
  const statuses = new Map<string, string>();
  const receipts = new Map<string, string>();
  const engine = {
    getWorkflowDefinitionVersion: async () => null,
    getWorkflowDefinition: async () => ({}),
    ensureTaskDef: async () => {},
    registerWorkflow: async () => {},
    startWorkflow: vi.fn(
      async (
        _name: string,
        _version: number,
        _input: unknown,
        key?: string,
      ): Promise<string> => {
        const id = randomUUID();
        if (key) receipts.set(key, id);
        return id;
      },
    ),
    findCorrelatedWorkflow: async (_name: string, key: string) =>
      receipts.get(key) ?? null,
    getWorkflowExecution: async (id: string) => {
      const status = statuses.get(id) ?? 'RUNNING';
      if (status === 'UNAVAILABLE')
        throw new ConductorRequestError(500, '/test', 'engine unavailable');
      return { status, tasks: [] };
    },
    retryWorkflow: async (id: string) => {
      statuses.set(id, 'RUNNING');
    },
  };
  const conductor = engine as unknown as ConductorAdapter;
  const service = new WorkflowsService(db, conductor);
  const projection = new ExecutionProjectionService(db, conductor, service);
  const control = new ExecutionControlService(db, conductor, projection);
  const executions = new ExecutionsService(
    db,
    conductor,
    service,
    projection,
    new ExecutionHumanTasksService(db, conductor, projection),
    control,
  );
  const triggers = new TriggersService(db, service, executions);
  const dashboard = new DashboardService(db, executions);

  beforeAll(async () => {
    const [existing] = await db
      .select({ id: workflows.id })
      .from(workflows)
      .limit(1);
    if (existing) throw new Error('需要空的独立测试库');
  });

  afterAll(async () => {
    try {
      if (!ids.length) return;
      await db
        .delete(triggerRecords)
        .where(inArray(triggerRecords.workflowId, ids));
      await db
        .delete(workflowRuns)
        .where(inArray(workflowRuns.workflowId, ids));
      await db
        .delete(workflowTriggers)
        .where(inArray(workflowTriggers.workflowId, ids));
      await db
        .delete(workflowCapabilities)
        .where(inArray(workflowCapabilities.workflowId, ids));
      await db
        .delete(workflowVersions)
        .where(inArray(workflowVersions.workflowId, ids));
      await db.delete(workflows).where(inArray(workflows.id, ids));
    } finally {
      await client.end({ timeout: 5 });
    }
  });

  async function create() {
    const user = {
      userId: randomUUID(),
      username: 'test',
      roles: [],
      authSource: 'gateway_hmac' as const,
    };
    const { id } = await service.create({ name: '订单核对', ...draft }, user);
    ids.push(id);
    await service.publish(id, user, { versionLabel: '1.2.3' });
    const row = await service.requireRow(id, user);
    return { id, user, snapshot: row.publishedSnapshot! };
  }

  it('历史输入和智能体引用仅返回本人数据，区分草稿和正式版', async () => {
    const { id, user } = await create();
    const other = await create();
    const references = new AgentReferencesService(db);
    const test = await executions.startDraftTestRun(id, { input }, user);
    const next = structuredClone(draft);
    next.business.nodes.agent.agentCode = 'new-agent';
    await service.saveDraft(id, { ...next, expectedDraftRevision: 1 }, user);
    expect(await service.listTestInputHistory(id, user)).toMatchObject([
      { runId: test.runId, kind: 'test', input, businessIdentifier: 'CASE-42' },
    ]);
    await expect(
      service.listTestInputHistory(id, other.user),
    ).rejects.toMatchObject({
      response: { code: 'WORKFLOW_FORBIDDEN' },
    });
    const result = await references.list(undefined, user);
    expect(result.references).toMatchObject([
      {
        workflowId: id,
        source: 'draft',
        agentCode: 'new-agent',
        nodeId: 'agent',
      },
      {
        workflowId: id,
        source: 'published',
        agentCode: 'test',
        versionLabel: '1.2.3',
      },
    ]);
    expect((await references.list('new-agent', other.user)).references).toEqual(
      [],
    );
    expect((await references.list('new-agent')).references).toEqual([]);
    const document = await service.exportDefinition(id, user);
    const imported = await service.importDefinition(document, user);
    ids.push(imported.workflow.id);
    expect(imported.workflow.id).not.toBe(id);
    expect(imported.warnings).toContainEqual(
      expect.objectContaining({
        code: 'UNVERIFIED_AGENT_REFERENCE',
        nodeId: 'agent',
      }),
    );
    expect(
      await service.listTestInputHistory(imported.workflow.id, user),
    ).toEqual([]);
  });

  it('单节点测试保留裁剪范围，拒绝正式重跑，历史快照不随新草稿和新版改变', async () => {
    const { id, user } = await create();
    const test = await executions.startDraftTestRun(
      id,
      { nodeId: 'agent', input },
      user,
    );
    const count = engine.startWorkflow.mock.calls.length;
    await expect(executions.rerunRun(test.runId, user)).rejects.toMatchObject({
      response: { code: 'TEST_RERUN_FORBIDDEN' },
    });
    expect(engine.startWorkflow).toHaveBeenCalledTimes(count);
    const actual = await executions.startRun(
      id,
      { input, expectedVersion: 1 },
      {},
      user,
    );
    const next = structuredClone(draft);
    next.canvas.nodes[1].label = '新名字';
    await service.saveDraft(id, { ...next, expectedDraftRevision: 1 }, user);
    await service.publish(id, user);
    await expect(
      executions.startRun(id, { input, expectedVersion: 1 }, {}, user),
    ).rejects.toMatchObject({
      response: { code: 'PUBLISHED_VERSION_CHANGED' },
    });
    const views = await executions.listRuns(id, user);
    expect(views).toHaveLength(2);
    expect(views.map((view) => view.businessIdentifier)).toEqual([
      'CASE-42',
      'CASE-42',
    ]);
    expect(
      (
        await executions.listRunsGlobal(
          {
            keyword: 'case-42',
            kind: 'production',
          },
          user,
        )
      ).items.map((view) => view.businessIdentifier),
    ).toEqual(['CASE-42']);
    for (const view of views)
      expect(view.definitionSnapshot?.canvas.nodes[1].label).toBe('agent');
    const clipped = await executions.getRun(test.runId, user);
    expect(
      clipped.definitionSnapshot?.canvas.nodes.map((n) => n.id),
    ).not.toContain('end');
    expect((await executions.getRun(actual.runId, user)).versionLabel).toBe(
      '1.2.3',
    );
    await service.rollback(id, '1', user);
    const meta = await executions.getRunMeta(actual.runId, user);
    expect(
      (await executions.buildRunViewFromMeta(meta)).definitionSnapshot?.canvas
        .nodes[1].label,
    ).toBe('agent');
  });

  it('重新执行固定确认的正式版，拒绝旧确认或替换原运行输入', async () => {
    const { id, user } = await create();
    const run = await executions.startRun(id, { input }, {}, user);
    const next = structuredClone(draft);
    next.canvas.nodes[1].label = '升级审核';
    await service.saveDraft(id, { ...next, expectedDraftRevision: 1 }, user);
    await service.publish(id, user);
    engine.startWorkflow.mockClear();
    for (const body of [undefined, { expectedVersion: 1 }]) {
      await expect(
        executions.rerunRun(run.runId, user, body),
      ).rejects.toMatchObject({
        response: { code: 'PUBLISHED_VERSION_CHANGED' },
      });
    }
    await expect(
      executions.rerunRun(run.runId, user, {
        expectedVersion: 2,
        input: { ids: [8] },
      }),
    ).rejects.toThrow('版本参数不合法');
    expect(engine.startWorkflow).not.toHaveBeenCalled();
    await executions.rerunRun(run.runId, user, { expectedVersion: 2 });
    expect(engine.startWorkflow).toHaveBeenCalledTimes(1);
    expect(engine.startWorkflow.mock.calls[0].slice(1, 3)).toEqual([2, input]);
  });

  it('工作流列表仅展示本人最近正式运行，刷新最新状态且不计入测试运行', async () => {
    const { id, user } = await create();
    const [production] = await db
      .insert(workflowRuns)
      .values({
        workflowId: id,
        workflowVersion: 1,
        kind: 'production',
        input,
        businessIdentifier: 'CASE-42',
        conductorWorkflowId: 'recent-production',
        engineStatus: 'RUNNING',
      })
      .returning();
    statuses.set('recent-production', 'FAILED');
    await db.insert(workflowRuns).values({
      workflowId: id,
      workflowVersion: 1,
      kind: 'test',
      input,
      conductorWorkflowId: 'newer-test',
      createdAt: new Date(Date.now() + 1000),
    });
    statuses.set('newer-test', 'COMPLETED');

    const [listed] = await service.list(user);
    expect(listed.lastProductionRun).toMatchObject({
      runId: production.id,
      status: 'FAILED',
    });
    expect(listed.lastProductionRun?.createdAt).toEqual(production.createdAt);
  });

  it('连接池中并发启动只受理一次，拒绝后可继续请求，固定版本和重跑也遵守并发规则', async () => {
    const { id, snapshot } = await create();
    await service.updateSettings(id, { concurrencyPolicy: 'reject' });
    const blocked = deferred<string>();
    const started = deferred<void>();
    engine.startWorkflow.mockClear().mockImplementationOnce(() => {
      started.resolve();
      return blocked.promise;
    });
    const first = executions.startRun(id, { input });
    await started.promise;
    try {
      const results = await Promise.allSettled([
        executions.startRun(id, { input }),
        executions.startPinnedRun(id, 1, snapshot, input),
      ]);
      for (const outcome of results)
        expect(outcome).toMatchObject({
          status: 'rejected',
          reason: { response: { code: 'CONCURRENT_RUN_REJECTED' } },
        });
      expect(engine.startWorkflow).toHaveBeenCalledTimes(1);
    } finally {
      blocked.resolve('first');
    }
    const accepted = await first;
    statuses.set('first', 'PAUSED');
    await db.insert(workflowRuns).values(
      Array.from({ length: 11 }, () => {
        const key = randomUUID();
        statuses.set(key, 'COMPLETED');
        return {
          workflowId: id,
          input,
          workflowVersion: 1,
          conductorWorkflowId: key,
        };
      }),
    );
    await expect(executions.rerunRun(accepted.runId)).rejects.toMatchObject({
      response: { code: 'CONCURRENT_RUN_REJECTED' },
    });
    statuses.set('first', 'UNAVAILABLE');
    await expect(executions.startRun(id, { input })).rejects.toMatchObject({
      response: { code: 'CONCURRENT_RUN_REJECTED' },
    });
    statuses.set('first', 'FAILED');
    await expect(executions.startRun(id, { input })).resolves.toMatchObject({
      workflowId: id,
    });
    expect(engine.startWorkflow).toHaveBeenCalledTimes(2);
    const denied = await db
      .select()
      .from(triggerRecords)
      .where(
        and(
          eq(triggerRecords.workflowId, id),
          eq(triggerRecords.status, 'rejected'),
        ),
      );
    expect(denied).toHaveLength(4);
  });

  it('拒绝跨用户调用，固定能力仍运行旧版，升级与回滚都必须匹配现有输入', async () => {
    const { id, user } = await create();
    const capabilities = new CapabilitiesService(db, service, executions);
    const key = 'cap-' + id;
    const capability = await capabilities.openCapability(id, { key }, user);
    const asOwner = (userId: string) =>
      ({
        getIdentityMode: () => 'user_delegated',
        userId: () => userId,
      }) as never;
    engine.startWorkflow.mockClear();
    await expect(
      capabilities.invokeCapabilityByKey(key, { input }, asOwner('another')),
    ).rejects.toMatchObject({
      response: { code: 'CAPABILITY_OWNER_REQUIRED' },
    });
    const updated = structuredClone(draft);
    updated.business.nodes.start.inputSchema.push({
      name: 'other',
      type: 'array',
      itemType: 'number',
      required: true,
    });
    await service.saveDraft(id, { ...updated, expectedDraftRevision: 1 }, user);
    await service.publish(id, user);
    await expect(
      capabilities.upgradeCapability(capability.id, user),
    ).rejects.toMatchObject({ response: { code: 'CAPABILITY_INCOMPATIBLE' } });
    const trigger = await triggers.create(
      id,
      {
        type: 'schedule',
        name: '新版规则',
        config: {
          cronExpression: '1 2 * * *',
          staticInput: { ...input, other: [2] },
        },
      },
      user,
    );
    await expect(service.rollback(id, '1', user)).rejects.toMatchObject({
      response: { code: 'TRIGGER_INPUT_INCOMPATIBLE' },
    });
    await expect(
      triggers.fireFromApi(trigger.id, { expectedVersion: 1 }, user),
    ).rejects.toMatchObject({
      response: { code: 'PUBLISHED_VERSION_CHANGED' },
    });
    expect(engine.startWorkflow).not.toHaveBeenCalled();
    await expect(
      capabilities.invokeCapabilityByKey(key, { input }, asOwner(user.userId)),
    ).resolves.toMatchObject({ workflowVersion: 1 });
    await triggers.setEnabled(trigger.id, false, user);
    await service.rollback(id, '1', user);
    await expect(
      triggers.setEnabled(trigger.id, true, user),
    ).rejects.toMatchObject({
      response: { code: 'TRIGGER_INPUT_INCOMPATIBLE' },
    });
  });

  it('所有入口拒绝错误数组，停用的规则启用前必须匹配正式版', async () => {
    const { id, snapshot } = await create();
    engine.startWorkflow.mockClear();
    const hook = await triggers.create(id, { type: 'webhook', name: 'hook' });
    const schedule = await triggers.create(id, {
      type: 'schedule',
      name: 'schedule',
      enabled: false,
      config: { cronExpression: '* * * * *', staticInput: incorrect },
    });
    await expect(triggers.setEnabled(schedule.id, true)).rejects.toMatchObject({
      response: { code: 'TRIGGER_INPUT_INCOMPATIBLE' },
    });
    for (const call of [
      () => executions.startRun(id, { input: incorrect }),
      () => executions.startPinnedRun(id, 1, snapshot, incorrect),
      () => triggers.receiveWebhook(hook.id, incorrect),
      () => triggers.fireFromApi(schedule.id, {}),
    ])
      await expect(call()).rejects.toBeDefined();
    expect(engine.startWorkflow).not.toHaveBeenCalled();
  });

  it.each(['unsent', 'lost', 'database'] as const)(
    '定时触发 %s 故障保留一笔审计且外部只执行一次',
    async (failure) => {
      const { id } = await create();
      const trigger = await triggers.create(id, {
        type: 'schedule',
        name: 'minute',
        config: { cronExpression: '* * * * *', staticInput: input },
      });
      const due = {
        triggerId: trigger.id,
        source: 'schedule' as const,
        slotMinute: 123,
      };
      const sent: string[] = [];
      engine.startWorkflow.mockClear();
      const deliver = async (
        _name: string,
        _version: number,
        _input: unknown,
        key?: string,
      ): Promise<string> => {
        sent.push(key!);
        const receipt = randomUUID();
        receipts.set(key!, receipt);
        if (failure === 'lost') throw new Error('lost receipt');
        if (failure === 'database')
          vi.spyOn(db, 'transaction').mockRejectedValueOnce(
            new Error('database connection lost'),
          );
        return receipt;
      };
      if (failure === 'unsent')
        engine.startWorkflow.mockRejectedValueOnce(
          new Error('unsent', {
            cause: Object.assign(new Error(), { code: 'ECONNREFUSED' }),
          }),
        );
      engine.startWorkflow.mockImplementationOnce(deliver);
      await Promise.allSettled([
        executions.startRun(id, { input }, due),
        executions.startRun(id, { input }, due),
      ]);
      expect(sent).toHaveLength(1);
      const audit = () =>
        db
          .select()
          .from(triggerRecords)
          .where(eq(triggerRecords.workflowId, id));
      expect(await audit()).toMatchObject([
        {
          id: sent[0],
          slotMinute: 123,
          status: failure === 'unsent' ? 'accepted' : 'unknown',
        },
      ]);
      await db
        .update(triggerRecords)
        .set({ checkedAt: new Date(0) })
        .where(eq(triggerRecords.workflowId, id));
      await Promise.all([
        executions.reconcileStarts(),
        executions.reconcileStarts(),
      ]);
      expect(await audit()).toMatchObject([
        { status: 'accepted', runId: sent[0] },
      ]);
      const runs = await db
        .select()
        .from(workflowRuns)
        .where(eq(workflowRuns.workflowId, id));
      expect(runs).toMatchObject([
        { conductorWorkflowId: receipts.get(sent[0]) },
      ]);
      expect(engine.startWorkflow).toHaveBeenCalledTimes(
        failure === 'unsent' ? 2 : 1,
      );
      await triggers.setEnabled(trigger.id, false);
      vi.restoreAllMocks();
    },
  );

  it('定时器扫描多次与多实例竞态使用相同分钟槽，空回执不允许盲发', async () => {
    const { id } = await create();
    const trigger = await triggers.create(id, {
      type: 'schedule',
      name: 'minute',
      config: { cronExpression: '* * * * *', staticInput: input },
    });
    engine.startWorkflow
      .mockClear()
      .mockRejectedValueOnce(new Error('timeout'));
    const another = new TriggersService(db, service, executions);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-02T03:04:05Z'));
    try {
      await Promise.all([
        triggers['tickSchedules'](),
        another['tickSchedules'](),
      ]);
      await triggers['tickSchedules']();
      await db
        .update(triggerRecords)
        .set({ checkedAt: new Date(0) })
        .where(eq(triggerRecords.workflowId, id));
      await executions.reconcileStarts();
      expect(engine.startWorkflow).toHaveBeenCalledTimes(1);
      expect(
        await db
          .select()
          .from(triggerRecords)
          .where(eq(triggerRecords.workflowId, id)),
      ).toMatchObject([
        {
          status: 'unknown',
          triggerId: trigger.id,
          slotMinute: Math.floor(Date.now() / 60000),
        },
      ]);
      expect(
        await db
          .select()
          .from(workflowRuns)
          .where(eq(workflowRuns.workflowId, id)),
      ).toHaveLength(0);
    } finally {
      vi.useRealTimers();
      await triggers.setEnabled(trigger.id, false);
    }
  });

  it('恢复旧失败记录、关键词与状态分页，近24小时统计只含本人正式运行，原生重试使投影失效', async () => {
    const { id, user } = await create();
    expect((await dashboard.getSummary(user)).runs.last24h).toBe(0);
    const now = Date.now();
    const seed = async (
      status: string,
      age: number,
      kind: 'production' | 'test' = 'production',
    ) => {
      const key = randomUUID();
      statuses.set(key, status);
      const [row] = await db
        .insert(workflowRuns)
        .values({
          workflowId: id,
          workflowVersion: 1,
          kind,
          input,
          conductorWorkflowId: key,
          createdAt: new Date(now - age),
        })
        .returning();
      return row;
    };
    await seed('FAILED', 2000, 'test');
    expect((await dashboard.getSummary(user)).runs.last24h).toBe(0);
    await seed('COMPLETED', 90000000);
    const old = await seed('FAILED', 30000);
    await db.insert(workflowRuns).values(
      Array.from({ length: 200 }, () => {
        const key = randomUUID();
        statuses.set(key, 'COMPLETED');
        return {
          workflowId: id,
          workflowVersion: 1,
          input,
          conductorWorkflowId: key,
        };
      }),
    );
    const filter = { status: 'FAILED', kind: 'production' as const, limit: 1 };
    const result = await executions.listRunsGlobal(filter, user);
    expect(result.total).toBe(1);
    expect(result.items[0].runId).toBe(old.id);
    expect(
      (await executions.listRunsGlobal({ keyword: old.id }, user)).total,
    ).toBe(1);
    await seed('TERMINATED', 500);
    await seed('TIMED_OUT', 600);
    await seed('UNAVAILABLE', 700);
    await seed('PAUSED', 800);
    const summary = await dashboard.getSummary(user);
    expect(summary.runs).toMatchObject({
      last24h: 205,
      completed: 200,
      failed: 2,
      cancelled: 1,
      unknown: 1,
      paused: 1,
      running: 0,
    });
    expect(summary.recentFailedRuns.map((run) => run.status)).toEqual([
      'TIMED_OUT',
      'FAILED',
    ]);
    await executions.retryFailedRun(old.id, user);
    expect((await executions.listRunsGlobal(filter, user)).total).toBe(0);
    expect(
      (await executions.listRunsGlobal({ status: 'RUNNING' }, user)).total,
    ).toBe(1);
  }, 20000);
});
