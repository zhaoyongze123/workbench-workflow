import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  blueprintToCanvasAndBusiness,
  compileWorkflowDraft,
  summarizePublishChanges,
  summarizeTriggerChanges,
  validateWorkflowDraft,
} from '@workbench-workflow/contracts';
import { describe, expect, it, vi } from 'vitest';
import { parseCronExpression } from '../triggers/cron-schedule.js';
import {
  scheduleConfigSchema,
  webhookConfigSchema,
} from '../workflows/trigger-compatibility.js';
import type { WorkflowsService } from '../workflows/workflows.service.js';
import type { TriggersService } from '../triggers/triggers.service.js';
import type { ExecutionsService } from '../executions/executions.service.js';
import type { ExecutionProjectionService } from '../executions/execution-projection.service.js';
import type { ExecutionSessionService } from '../executions/execution-session.service.js';
import type { WorkbenchPort } from '../integrations/workbench/workbench.port.js';
import type { WorkflowDelegationsService } from '../workflows/workflow-delegations.service.js';
import { AX_TEMPLATE_INDEX, getAxGuide } from './ax-guides.js';
import { AxWorkflowService } from './ax-workflow.service.js';

const WF_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID = '22222222-2222-4222-8222-222222222222';
const USER = {
  userId: '900000000000000002',
  username: 'admin',
  roles: [],
  authSource: 'gateway_hmac' as const,
};

function createDbMock(overrides?: {
  onTxUpdate?: (setValues: unknown) => void;
  existingTriggers?: Array<{ id: string; name: string; type: string; config: Record<string, unknown> }>;
  onTxInsertTrigger?: (values: unknown) => void;
  onTxUpdateTrigger?: (values: unknown) => void;
}) {
  const idempStore = new Map<string, Record<string, unknown>>();

  const makeChain = (rows: unknown[] = []) => {
    const p = Promise.resolve(rows) as Promise<unknown[]> & {
      limit: () => Promise<unknown[]>;
    };
    p.limit = async () => rows;
    return p;
  };

  const db = {
    delete: () => ({
      where: async () => undefined,
    }),
    insert: () => ({
      values: (vals: Record<string, unknown>) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            const key = `${vals.ownerUserId}:${vals.action}:${vals.idempotencyKey}`;
            if (idempStore.has(key)) return [];
            idempStore.set(key, { ...vals });
            return [vals];
          },
        }),
      }),
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => Array.from(idempStore.values()),
        }),
      }),
    }),
    update: () => ({
      set: (vals: Record<string, unknown>) => ({
        where: async () => {
          for (const [k, existing] of idempStore.entries()) {
            idempStore.set(k, { ...existing, ...vals });
          }
        },
      }),
    }),
    transaction: async <T>(
      fn: (txArg: unknown) => Promise<T>,
    ): Promise<T> => {
      const tx = {
        insert: () => ({
          values: (vals: unknown) => {
            overrides?.onTxInsertTrigger?.(vals);
            return {
              returning: async () => [{ id: WF_ID, draftRevision: 1 }],
            };
          },
        }),
        update: () => ({
          set: (vals: unknown) => {
            overrides?.onTxUpdate?.(vals);
            overrides?.onTxUpdateTrigger?.(vals);
            return {
              where: () => ({
                returning: async () => [{ id: WF_ID, draftRevision: 4 }],
              }),
            };
          },
        }),
        delete: () => ({
          where: async () => undefined,
        }),
        select: () => ({
          from: () => ({
            where: () => {
              const rows = overrides?.existingTriggers ?? [];
              const res = makeChain(rows);
              res.limit = async () => [{ publishedSnapshot: null }];
              return res;
            },
          }),
        }),
      };
      return fn(tx);
    },
  };

  return { db, idempStore };
}

describe('AxWorkflowService & Operational AX Regression', () => {
  it('全部 4 个内置 AX 模板替换 agentCode 后均可真实解析、校验并通过 Conductor 编译', () => {
    for (const meta of AX_TEMPLATE_INDEX) {
      const guide = getAxGuide(`template:${meta.id}`);
      expect(guide.blueprintExample).toBeDefined();
      const rawJson = JSON.stringify(guide.blueprintExample).replace(
        /<替换为[^>]+>/g,
        'real-agent-code',
      );
      const bp = JSON.parse(rawJson);
      const converted = blueprintToCanvasAndBusiness(bp);
      const validation = validateWorkflowDraft({
        workflowId: WF_ID,
        canvas: converted.canvas,
        business: converted.business,
      });
      expect(validation.valid).toBe(true);
      const compiled = compileWorkflowDraft({
        workflowId: WF_ID,
        version: 1,
        canvas: converted.canvas,
        business: converted.business,
      });
      expect(compiled.workflowDef.tasks.length).toBeGreaterThan(0);
    }
  });

  it('触发器指南、patch 指南与共享 diff 工具符合真实契约', () => {
    const trigGuide = getAxGuide('triggers');
    expect(trigGuide.content).toContain('zoneId');
    expect(trigGuide.content).not.toContain('"timezone"');

    const sched = scheduleConfigSchema.parse({
      cronExpression: '0 9 * * 1-5',
      zoneId: 'Asia/Shanghai',
      inputMapping: {},
      staticInput: {},
    });
    expect(() => parseCronExpression(sched.cronExpression, sched.zoneId)).not.toThrow();
    expect(
      webhookConfigSchema.parse({ secret: 'whsec_example_123456', inputMapping: {} }).secret,
    ).toBe('whsec_example_123456');

    const triggerDiffs = summarizeTriggerChanges(
      [{ name: '定时', type: 'schedule', enabled: true, config: { cronExpression: '0 9 * * 1-5' } }],
      [{ name: '定时', type: 'schedule', enabled: false, config: { cronExpression: '0 9 * * 1' } }],
    );
    expect(triggerDiffs[0]).toContain('启用');
    expect(triggerDiffs[0]).toContain('配置');
    expect(summarizePublishChanges).toBeTypeOf('function');
  });

  it('inspectContext 支持关键词筛选、分页与最近运行摘要', async () => {
    const now = new Date('2026-12-28T10:00:00.000Z');
    const workflows = {
      list: vi.fn().mockResolvedValue([
        {
          id: WF_ID,
          name: '日报自动生成',
          draftRevision: 2,
          publishedVersion: 1,
          publishedVersionLabel: '1.0.0',
          hasUnpublishedChanges: false,
          enabled: true,
          concurrencyPolicy: 'allow',
          updatedAt: now,
          lastProductionRun: { runId: RUN_ID, status: 'COMPLETED', createdAt: now },
        },
        {
          id: '33333333-3333-4333-8333-333333333333',
          name: '客户分析',
          draftRevision: 1,
          publishedVersion: null,
          publishedVersionLabel: null,
          hasUnpublishedChanges: false,
          enabled: true,
          concurrencyPolicy: 'allow',
          updatedAt: now,
          lastProductionRun: null,
        },
      ]),
    } as unknown as WorkflowsService;

    const workbench = {
      listAgents: vi.fn().mockResolvedValue([
        { id: 'collector', name: '数据采集', description: '采集 Studio 数据' },
        { id: 'oa-approver', name: 'OA审批', description: '发起审批' },
      ]),
    } as unknown as WorkbenchPort;

    const { db } = createDbMock();
    const svc = new AxWorkflowService(
      db as never,
      workflows,
      {} as TriggersService,
      {} as ExecutionsService,
      {} as ExecutionProjectionService,
      workbench,
    );

    const res = await svc.inspectContext({ keyword: '日报', agentKeyword: '采集' }, USER, null);
    expect(res.data.workflowTotal).toBe(1);
    expect(res.data.workflows[0].lastRunId).toBe(RUN_ID);
    expect(res.data.agentTotal).toBe(1);
    expect(res.data.agents[0].agentCode).toBe('collector');
  });

  it('workflow.get 支持 nodes(含start/end)、diff、test_scope 与 readiness（含未来计划时间与委托核查）', async () => {
    const bp = blueprintToCanvasAndBusiness({
      name: '每周经营报告',
      start: { inputSchema: [{ name: 'dept', label: '部门', type: 'string', required: false }] },
      nodes: [
        {
          id: 'collect',
          kind: 'agent',
          label: '采集',
          agentCode: 'collector',
          instruction: '采集部门数据',
          outputSchema: [{ name: 'summary', type: 'string', required: true }],
        },
      ],
      end: { outputs: [{ name: 'summary', value: '${collect.output.summary}' }] },
    });

    const row = {
      id: WF_ID,
      name: '每周经营报告',
      draftRevision: 3,
      publishedVersion: 1,
      publishedVersionLabel: '1.0.0',
      hasUnpublishedChanges: false,
      enabled: true,
      canvas: bp.canvas,
      business: bp.business,
      businessConfig: bp.business,
      publishedSnapshot: { canvas: bp.canvas, business: bp.business },
    };

    const workflows = {
      get: vi.fn().mockResolvedValue(row),
      requireRow: vi.fn().mockResolvedValue(row),
    } as unknown as WorkflowsService;

    const triggers = {
      listForWorkflow: vi.fn().mockResolvedValue([
        {
          id: 't1',
          name: '每周一9点',
          type: 'schedule',
          enabled: true,
          config: { cronExpression: '0 9 * * 1', zoneId: 'Asia/Shanghai', staticInput: {} },
        },
      ]),
    } as unknown as TriggersService;

    const delegations = {
      getStatus: vi.fn().mockResolvedValue({
        delegation: { status: 'expired', expiresAt: '2026-12-01T00:00:00.000Z' },
        workbenchOrigin: 'https://dev.workbench.aos.work',
      }),
    } as unknown as WorkflowDelegationsService;

    const projection = {
      listRunsGlobal: vi.fn().mockResolvedValue({ items: [], total: 0, limit: 1, offset: 0 }),
    } as unknown as ExecutionProjectionService;

    const { db } = createDbMock();
    const svc = new AxWorkflowService(
      db as never,
      workflows,
      triggers,
      {} as ExecutionsService,
      projection,
      { listAgents: vi.fn().mockResolvedValue([{ id: 'collector', name: '采集' }]) } as unknown as WorkbenchPort,
      delegations,
    );

    const nodesRes = await svc.getWorkflow(
      { workflowId: WF_ID, view: 'nodes', nodeIds: ['start', 'end'] },
      USER,
      null,
    );
    expect((nodesRes.data.nodes as Array<{ id: string }>).map((n) => n.id)).toEqual(['start', 'end']);

    const diffRes = await svc.getWorkflow({ workflowId: WF_ID, view: 'diff' }, USER, null);
    expect(diffRes.data.changesFromPublished).toEqual(['与当前正式版本无变化']);

    const scopeRes = await svc.getWorkflow(
      { workflowId: WF_ID, view: 'test_scope', testNodeId: 'collect' },
      USER,
      null,
    );
    expect(scopeRes.data.canTestSingleNode).toBe(true);
    expect((scopeRes.data.nodesToExecute as Array<{ id: string }>).map((n) => n.id)).toEqual([
      'start',
      'collect',
    ]);

    const readyRes = await svc.getWorkflow({ workflowId: WF_ID, view: 'readiness' }, USER, null);
    expect(readyRes.data.readyForManualRun).toBe(true);
    expect(readyRes.data.readyForAutoRun).toBe(false);
    expect((readyRes.data.blockers as string[]).join(';')).toContain('过期');
    const triggersCheck = (readyRes.data.checks as { triggers: Array<{ nextSchedules?: unknown[] }> }).triggers;
    expect(triggersCheck[0].nextSchedules?.length).toBeGreaterThan(0);
  });

  it('saveBlueprint 不再为无默认值必填 number/boolean 填 0/true 假值，且 dryRun 校验证件/触发器兼容', async () => {
    const { db } = createDbMock();
    const row = {
      id: WF_ID,
      name: '带必填参数',
      draftRevision: 1,
      canvas: {
        nodes: [
          { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
          { id: 'end', kind: 'end', label: '结束', position: { x: 300, y: 0 } },
        ],
        edges: [{ id: 'e1', source: 'start', target: 'end' }],
      },
      businessConfig: {
        nodes: {
          start: {
            kind: 'start',
            inputSchema: [{ name: 'amount', label: '金额', type: 'number', required: true }],
          },
          end: { kind: 'end', outputs: [] },
        },
      },
      publishedSnapshot: {
        canvas: {
          nodes: [
            { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
            { id: 'end', kind: 'end', label: '结束', position: { x: 300, y: 0 } },
          ],
          edges: [{ id: 'e1', source: 'start', target: 'end' }],
        },
        business: {
          nodes: {
            start: {
              kind: 'start',
              inputSchema: [{ name: 'amount', label: '金额', type: 'number', required: true }],
            },
            end: { kind: 'end', outputs: [] },
          },
        },
      },
    };

    const svc = new AxWorkflowService(
      db as never,
      { requireRow: vi.fn().mockResolvedValue(row) } as unknown as WorkflowsService,
      { listForWorkflow: vi.fn().mockResolvedValue([]) } as unknown as TriggersService,
      {} as ExecutionsService,
      {} as ExecutionProjectionService,
      { listAgents: vi.fn().mockResolvedValue([]) } as unknown as WorkbenchPort,
    );

    // dryRun 启用触发器但缺少正式版必填输入 amount，必须直接在预检拦截
    await expect(
      svc.saveBlueprint(
        {
          workflowId: WF_ID,
          expectedDraftRevision: 1,
          dryRun: true,
          blueprint: {
            name: '带必填参数',
            start: {
              inputSchema: [{ name: 'amount', label: '金额', type: 'number', required: true }],
            },
            nodes: [],
            triggers: [
              {
                name: '每天9点',
                type: 'schedule',
                enabled: true,
                config: { cronExpression: '0 9 * * *', zoneId: 'Asia/Shanghai' },
              },
            ],
          },
        },
        USER,
        null,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    // 正常保存含必填 number/boolean 的流程时，suggestedInput.input 不得填入 0/true 假值
    const saved = await svc.saveBlueprint(
      {
        blueprint: {
          name: '新金额流程',
          start: {
            inputSchema: [
              { name: 'amount', label: '金额', type: 'number', required: true },
              { name: 'urgent', label: '是否加急', type: 'boolean', required: true },
            ],
          },
          nodes: [
            {
              id: 'a1',
              kind: 'agent',
              label: '处理',
              agentCode: 'collector',
              instruction: '处理 ${workflow.input.amount}',
            },
          ],
        },
      },
      USER,
      null,
    );
    const runStep = saved.nextSteps?.find((s) => s.action === 'workflow.run.execute');
    expect(runStep?.suggestedInput?.input).toEqual({});
    expect(runStep?.reason).toContain('amount');
    expect(runStep?.reason).toContain('urgent');
  });

  it('executeRun 拒绝 production+testNodeId 混用，且数据库级幂等校验请求指纹与防并发重放', async () => {
    const startRun = vi.fn().mockResolvedValue({
      runId: RUN_ID,
      workflowId: WF_ID,
      workflowVersion: 1,
      conductorWorkflowId: 'cw-1',
      source: 'manual',
    });

    const { db } = createDbMock();
    const svc = new AxWorkflowService(
      db as never,
      {} as WorkflowsService,
      {} as TriggersService,
      { startRun, startDraftTestRun: vi.fn() } as unknown as ExecutionsService,
      {} as ExecutionProjectionService,
      {} as WorkbenchPort,
    );

    await expect(
      svc.executeRun(
        { workflowId: WF_ID, mode: 'production', testNodeId: 'a1' },
        USER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    // 同键首次执行
    const r1 = await svc.executeRun(
      { workflowId: WF_ID, mode: 'production', idempotencyKey: 'exec-key-1' },
      USER,
    );
    // 同键同参重放直接返回缓存结果
    const r2 = await svc.executeRun(
      { workflowId: WF_ID, mode: 'production', idempotencyKey: 'exec-key-1' },
      USER,
    );
    expect(startRun).toHaveBeenCalledTimes(1);
    expect(r1).toEqual(r2);

    // 同键换用不同 workflowId 必须报 409 IDEMPOTENCY_CONFLICT
    await expect(
      svc.executeRun(
        {
          workflowId: '33333333-3333-4333-8333-333333333333',
          mode: 'production',
          idempotencyKey: 'exec-key-1',
        },
        USER,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('workflow.run.list 与 workflow.run.inspect 支持历史检索及 summary/failures/artifacts 分级披露', async () => {
    const createdAt = new Date('2026-12-28T09:00:00.000Z');
    const projection = {
      listRunsGlobal: vi.fn().mockResolvedValue({
        items: [
          {
            runId: RUN_ID,
            workflowId: WF_ID,
            workflowName: '日报',
            workflowVersion: 2,
            versionLabel: '1.1.0',
            kind: 'production',
            source: 'schedule',
            status: 'COMPLETED',
            businessIdentifier: 'ORD-001',
            reasonForIncompletion: null,
            startTime: 1000,
            endTime: 3500,
            createdAt,
            tasks: [],
          },
        ],
        total: 1,
        limit: 10,
        offset: 0,
      }),
      getRun: vi.fn().mockResolvedValue({
        runId: RUN_ID,
        workflowId: WF_ID,
        workflowName: '日报',
        kind: 'production',
        status: 'COMPLETED',
        output: { summary: '本周共 32 家门店' },
        reasonForIncompletion: null,
        startTime: 1000,
        endTime: 3500,
        pendingIntervention: null,
        tasks: [
          {
            taskId: 'task-1',
            referenceTaskName: 'report_agent',
            taskType: 'workbench_agent',
            status: 'COMPLETED',
            startTime: 1000,
            endTime: 3500,
            reasonForIncompletion: null,
            outputData: { hugeBody: 'x'.repeat(5000) },
          },
        ],
      }),
    } as unknown as ExecutionProjectionService;

    const sessionService = {
      listTaskOutputs: vi.fn().mockResolvedValue({
        items: [
          {
            outputId: 'out-1',
            name: '本周经营分析报告.xlsx',
            type: 'file',
            mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            sizeBytes: 24576,
          },
        ],
      }),
    } as unknown as ExecutionSessionService;

    const { db } = createDbMock();
    const svc = new AxWorkflowService(
      db as never,
      {} as WorkflowsService,
      {} as TriggersService,
      {} as ExecutionsService,
      projection,
      {} as WorkbenchPort,
      undefined,
      sessionService,
    );

    const listRes = await svc.listRuns({ keyword: 'ORD-001' }, USER);
    expect(listRes.data.total).toBe(1);
    expect((listRes.data.items as Array<{ runId: string }>)[0].runId).toBe(RUN_ID);

    const summaryRes = await svc.inspectRun({ runId: RUN_ID, view: 'summary' }, USER, null);
    expect(JSON.stringify(summaryRes)).not.toContain('xxxxx');

    const artifactsRes = await svc.inspectRun({ runId: RUN_ID, view: 'artifacts' }, USER, null);
    const artifacts = artifactsRes.data.artifacts as Array<{ name: string; downloadPath: string }>;
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0].name).toBe('本周经营分析报告.xlsx');
    expect(artifacts[0].downloadPath).toContain('/api/runs/');
  });
});
