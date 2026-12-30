import fs from 'node:fs';
import path from 'node:path';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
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
import { AxIdempotencyService } from './ax-idempotency.service.js';
import { AxQueryService } from './ax-query.service.js';
import { AxWorkflowService } from './ax-workflow.service.js';

const WF_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID = '22222222-2222-4222-8222-222222222222';
const RECORD_ID = '44444444-4444-4444-8444-444444444444';
const USER = {
  userId: '900000000000000002',
  username: 'admin',
  roles: [],
  authSource: 'gateway_hmac' as const,
};

function createDbMock(overrides?: {
  failCompletedPersist?: boolean;
  triggerTickets?: Array<Record<string, unknown>>;
}) {
  const idempStore = new Map<string, Record<string, unknown>>();
  const tickets = overrides?.triggerTickets ?? [];

  const db = {
    delete: () => ({
      where: async () => {
        // 仅在单元测试中按当前状态清理 processing/unknown
        for (const [k, v] of idempStore.entries()) {
          if (v.status === 'processing' || v.status === 'unknown') {
            idempStore.delete(k);
          }
        }
      },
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
      from: (table: unknown) => ({
        where: () => ({
          limit: async () => {
            // 通过表名或字段区分 trigger_records 与 ax_idempotency_records
            const tableName =
              table && typeof table === 'object' && Symbol.for('drizzle:Name') in table
                ? (table as Record<symbol, string>)[Symbol.for('drizzle:Name')]
                : '';
            if (tableName === 'trigger_records') {
              return tickets;
            }
            return Array.from(idempStore.values());
          },
        }),
      }),
    }),
    update: () => ({
      set: (vals: Record<string, unknown>) => ({
        where: async () => {
          if (overrides?.failCompletedPersist && vals.status === 'completed') {
            throw new Error('simulated persist failure');
          }
          for (const [k, existing] of idempStore.entries()) {
            idempStore.set(k, { ...existing, ...vals });
          }
        },
      }),
    }),
    transaction: async <T>(fn: (txArg: unknown) => Promise<T>): Promise<T> => {
      return fn({});
    },
  };

  return { db, idempStore };
}

function createAxBundle(params?: {
  dbOverrides?: Parameters<typeof createDbMock>[0];
  workflows?: Partial<WorkflowsService>;
  triggers?: Partial<TriggersService>;
  executions?: Partial<ExecutionsService>;
  projection?: Partial<ExecutionProjectionService>;
  workbench?: Partial<WorkbenchPort>;
  delegations?: Partial<WorkflowDelegationsService>;
  sessionService?: Partial<ExecutionSessionService>;
}) {
  const { db, idempStore } = createDbMock(params?.dbOverrides);
  const workflows = {
    saveDraftInTx: vi.fn().mockResolvedValue({
      workflowId: WF_ID,
      draftRevision: 1,
      created: true,
    }),
    ...params?.workflows,
  } as unknown as WorkflowsService;
  const triggers = {
    listForWorkflow: vi.fn().mockResolvedValue([]),
    listRecords: vi.fn().mockResolvedValue([]),
    syncWorkflowTriggersInTx: vi.fn().mockResolvedValue(undefined),
    ...params?.triggers,
  } as unknown as TriggersService;
  const executions = {
    ...params?.executions,
  } as unknown as ExecutionsService;
  const projection = {
    listRunsGlobal: vi.fn().mockResolvedValue({
      items: [],
      total: 0,
      limit: 10,
      offset: 0,
    }),
    ...params?.projection,
  } as unknown as ExecutionProjectionService;
  const workbench = {
    listAgents: vi.fn().mockResolvedValue([]),
    ...params?.workbench,
  } as unknown as WorkbenchPort;
  const delegations = params?.delegations as
    | WorkflowDelegationsService
    | undefined;
  const sessionService = params?.sessionService as
    | ExecutionSessionService
    | undefined;

  const idempotency = new AxIdempotencyService(db as never);
  const query = new AxQueryService(
    workflows,
    triggers,
    projection,
    workbench,
    delegations,
    sessionService,
  );
  const svc = new AxWorkflowService(
    db as never,
    workflows,
    triggers,
    executions,
    query,
    idempotency,
    workbench,
    delegations,
  );

  return { svc, idempotency, query, idempStore, workflows, triggers };
}

describe('AxWorkflowService & Operational AX Regression', () => {
  it('Drizzle 官方迁移清单 _journal.json 与目录中的全部 16 个 SQL 文件一致（含 0014 与 0015）', () => {
    const drizzleDir = path.resolve(import.meta.dirname, '../../drizzle');
    const sqlFiles = fs
      .readdirSync(drizzleDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    const journal = JSON.parse(
      fs.readFileSync(path.join(drizzleDir, 'meta/_journal.json'), 'utf8'),
    ) as { entries: Array<{ idx: number; tag: string }> };

    expect(sqlFiles).toHaveLength(17);
    expect(journal.entries).toHaveLength(17);
    expect(journal.entries.map((e) => `${e.tag}.sql`)).toEqual(sqlFiles);
    expect(journal.entries[14]?.tag).toBe('0014_agent_human_interventions');
    expect(journal.entries[15]?.tag).toBe('0015_ax_idempotency_records');
  });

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
    expect(trigGuide.content).toContain('applyLiveTriggerChanges');

    const sched = scheduleConfigSchema.parse({
      cronExpression: '0 9 * * 1-5',
      zoneId: 'Asia/Shanghai',
      inputMapping: {},
      staticInput: {},
    });
    expect(() =>
      parseCronExpression(sched.cronExpression, sched.zoneId),
    ).not.toThrow();
    expect(
      webhookConfigSchema.parse({
        secret: 'whsec_example_123456',
        inputMapping: {},
      }).secret,
    ).toBe('whsec_example_123456');

    const triggerDiffs = summarizeTriggerChanges(
      [
        {
          name: '定时',
          type: 'schedule',
          enabled: true,
          config: { cronExpression: '0 9 * * 1-5' },
        },
      ],
      [
        {
          name: '定时',
          type: 'schedule',
          enabled: false,
          config: { cronExpression: '0 9 * * 1' },
        },
      ],
    );
    expect(triggerDiffs[0]).toContain('启用');
    expect(triggerDiffs[0]).toContain('配置');
    expect(summarizePublishChanges).toBeTypeOf('function');
  });

  it('inspectContext 支持关键词筛选、分页与最近运行摘要', async () => {
    const now = new Date('2026-12-28T10:00:00.000Z');
    const { svc } = createAxBundle({
      workflows: {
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
            lastProductionRun: {
              runId: RUN_ID,
              status: 'COMPLETED',
              createdAt: now,
            },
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
      },
      workbench: {
        listAgents: vi.fn().mockResolvedValue([
          { id: 'collector', name: '数据采集', description: '采集 Studio 数据' },
          { id: 'oa-approver', name: 'OA审批', description: '发起审批' },
        ]),
      },
    });

    const res = await svc.inspectContext(
      { keyword: '日报', agentKeyword: '采集' },
      USER,
      null,
    );
    expect(res.data.workflowTotal).toBe(1);
    expect(res.data.workflows[0].lastRunId).toBe(RUN_ID);
    expect(res.data.agentTotal).toBe(1);
    expect(res.data.agents[0].agentCode).toBe('collector');
  });

  it('workflow.get 支持 nodes、无差异 diff(changeCount=0)、test_scope(TEST_NODE_NOT_FOUND 不扩大范围) 与 readiness(隔离草稿错误与缺失Agent)', async () => {
    const bp = blueprintToCanvasAndBusiness({
      name: '每周经营报告',
      start: {
        inputSchema: [
          { name: 'dept', label: '部门', type: 'string', required: false },
        ],
      },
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
      end: {
        outputs: [{ name: 'summary', value: '${collect.output.summary}' }],
      },
    });

    // 故意制造“草稿有错（删除 end 输出引用使其报错或缺失指令），但线上正式版完全正常”的场景
    const brokenDraftBusiness = structuredClone(bp.business);
    if (brokenDraftBusiness.nodes.collect.kind === 'agent') {
      brokenDraftBusiness.nodes.collect.instruction = '';
    }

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

    const { svc } = createAxBundle({
      workflows: {
        get: vi.fn().mockResolvedValue(row),
        requireRow: vi.fn().mockResolvedValue(row),
      },
      triggers: {
        listForWorkflow: vi.fn().mockResolvedValue([
          {
            id: 't1',
            name: '每周一9点',
            type: 'schedule',
            enabled: true,
            config: {
              cronExpression: '0 9 * * 1',
              zoneId: 'Asia/Shanghai',
              staticInput: {},
            },
          },
        ]),
      },
      delegations: {
        getStatus: vi.fn().mockResolvedValue({
          delegation: {
            status: 'approved',
            expiresAt: '2027-01-01T00:00:00.000Z',
          },
          workbenchOrigin: 'https://dev.workbench.aos.work',
        }),
      },
      workbench: {
        listAgents: vi
          .fn()
          .mockResolvedValue([{ id: 'collector', name: '采集' }]),
      },
    });

    const nodesRes = await svc.getWorkflow(
      { workflowId: WF_ID, view: 'nodes', nodeIds: ['start', 'end'] },
      USER,
      null,
    );
    expect(
      (nodesRes.data.nodes as Array<{ id: string }>).map((n) => n.id),
    ).toEqual(['start', 'end']);

    // P1-3: 无变化时 changeCount=0, hasChanges=false, summary 不含“1 项差异”
    const diffRes = await svc.getWorkflow(
      { workflowId: WF_ID, view: 'diff' },
      USER,
      null,
    );
    expect(diffRes.data.changeCount).toBe(0);
    expect(diffRes.data.hasChanges).toBe(false);
    expect(diffRes.data.changesFromPublished).toEqual([]);
    expect(diffRes.summary).not.toContain('1 项差异');
    expect(diffRes.data.triggersNote).toContain('实时配置');

    // P1-4: TEST_NODE_NOT_FOUND 只能引导重新定位节点，严禁建议 workflow.run.execute
    const missingNodeScope = await svc.getWorkflow(
      { workflowId: WF_ID, view: 'test_scope', testNodeId: 'non_existent' },
      USER,
      null,
    );
    expect(missingNodeScope.ok).toBe(false);
    expect(missingNodeScope.nextSteps?.[0]?.action).toBe('workflow.get');
    expect(
      missingNodeScope.nextSteps?.some((s) => s.action === 'workflow.run.execute'),
    ).toBe(false);

    // P1-1: readiness 正常情况下不使用“已完全就绪”绝对措辞
    const readyRes = await svc.getWorkflow(
      { workflowId: WF_ID, view: 'readiness' },
      USER,
      null,
    );
    expect(readyRes.data.publishedReadyForManualRun).toBe(true);
    expect(readyRes.data.publishedReadyForAutoRun).toBe(true);
    expect(readyRes.summary).not.toContain('已完全就绪');

    // P1-1: 正式版正常但未发布草稿有错 -> 正式版仍可运行，草稿单独提示不可发布
    const { svc: draftBrokenSvc } = createAxBundle({
      workflows: {
        get: vi.fn().mockResolvedValue({ ...row, business: brokenDraftBusiness }),
        requireRow: vi.fn().mockResolvedValue(row),
      },
      workbench: {
        listAgents: vi
          .fn()
          .mockResolvedValue([{ id: 'collector', name: '采集' }]),
      },
    });
    const draftBrokenReady = await draftBrokenSvc.getWorkflow(
      { workflowId: WF_ID, view: 'readiness' },
      USER,
      null,
    );
    expect(draftBrokenReady.data.draftReadyToPublish).toBe(false);
    expect(draftBrokenReady.data.publishedReadyForManualRun).toBe(true);

    // P1-1: 目录明确缺少正式版引用的 Agent -> publishedReadyForManualRun 为 false
    const { svc: missingAgentSvc } = createAxBundle({
      workflows: {
        get: vi.fn().mockResolvedValue(row),
        requireRow: vi.fn().mockResolvedValue(row),
      },
      workbench: {
        listAgents: vi
          .fn()
          .mockResolvedValue([{ id: 'other-agent', name: '其他' }]),
      },
    });
    const missingAgentReady = await missingAgentSvc.getWorkflow(
      { workflowId: WF_ID, view: 'readiness' },
      USER,
      null,
    );
    expect(missingAgentReady.data.publishedReadyForManualRun).toBe(false);
    expect((missingAgentReady.data.blockers as string[]).join(';')).toContain(
      'collector',
    );
  });

  it('saveBlueprint & patchBlueprint 守住线上已启用触发器修改边界（P0-3）', async () => {
    const bp = blueprintToCanvasAndBusiness({
      name: '线上定时流程',
      nodes: [
        {
          id: 'a1',
          kind: 'agent',
          label: '执行',
          agentCode: 'collector',
          instruction: '旧指令',
        },
      ],
    });
    const existingRow = {
      id: WF_ID,
      name: '线上定时流程',
      draftRevision: 2,
      publishedVersion: 1,
      canvas: bp.canvas,
      businessConfig: bp.business,
      publishedSnapshot: { canvas: bp.canvas, business: bp.business },
    };
    const currentTriggers = [
      {
        id: 't1',
        workflowId: WF_ID,
        workflowName: '线上定时流程',
        name: '每天9点',
        type: 'schedule' as const,
        enabled: true,
        config: {
          cronExpression: '0 9 * * *',
          zoneId: 'Asia/Shanghai',
          inputMapping: {},
          staticInput: {},
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];

    const saveDraftInTx = vi
      .fn()
      .mockResolvedValue({ workflowId: WF_ID, draftRevision: 3, created: false });
    const syncWorkflowTriggersInTx = vi.fn().mockResolvedValue(undefined);

    const { svc } = createAxBundle({
      workflows: {
        requireRow: vi.fn().mockResolvedValue(existingRow),
        saveDraftInTx,
      },
      triggers: {
        listForWorkflow: vi.fn().mockResolvedValue(currentTriggers),
        syncWorkflowTriggersInTx,
      },
      workbench: {
        listAgents: vi
          .fn()
          .mockResolvedValue([{ id: 'collector', name: '采集' }]),
      },
    });

    // 1. 仅修改节点指令，不涉及触发器 -> 直接保存且不触碰触发器
    const nodeOnly = await svc.patchBlueprint(
      {
        workflowId: WF_ID,
        expectedDraftRevision: 2,
        operations: [
          { op: 'update_node', nodeId: 'a1', patch: { instruction: '新指令' } },
        ],
      },
      USER,
      null,
    );
    expect(nodeOnly.ok).toBe(true);
    expect(syncWorkflowTriggersInTx).not.toHaveBeenCalled();

    // 2. 修改已启用触发器时间：dryRun 返回 liveTriggerImpact
    const dryRes = await svc.patchBlueprint(
      {
        workflowId: WF_ID,
        expectedDraftRevision: 2,
        dryRun: true,
        operations: [
          {
            op: 'upsert_trigger',
            trigger: {
              name: '每天9点',
              type: 'schedule',
              enabled: true,
              config: { cronExpression: '0 6 * * *', zoneId: 'Asia/Shanghai' },
            },
          },
        ],
      },
      USER,
      null,
    );
    expect(
      (dryRes.data.liveTriggerImpact as { requiresConfirmation: boolean })
        .requiresConfirmation,
    ).toBe(true);

    // 3. 未传 applyLiveTriggerChanges=true 正式修改已启用触发器 -> 直接阻断不落库
    saveDraftInTx.mockClear();
    const blockedRes = await svc.patchBlueprint(
      {
        workflowId: WF_ID,
        expectedDraftRevision: 2,
        operations: [
          {
            op: 'upsert_trigger',
            trigger: {
              name: '每天9点',
              type: 'schedule',
              enabled: true,
              config: { cronExpression: '0 6 * * *', zoneId: 'Asia/Shanghai' },
            },
          },
        ],
      },
      USER,
      null,
    );
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.data.requiresLiveTriggerConfirmation).toBe(true);
    expect(saveDraftInTx).not.toHaveBeenCalled();
    expect(syncWorkflowTriggersInTx).not.toHaveBeenCalled();

    // 4. 显式传入 applyLiveTriggerChanges=true 与预览指纹 -> 正常落库同步触发器
    const confirmedRes = await svc.patchBlueprint(
      {
        workflowId: WF_ID,
        expectedDraftRevision: 2,
        applyLiveTriggerChanges: true,
        expectedTriggersFingerprint: blockedRes.data
          .triggersFingerprint as string,
        operations: [
          {
            op: 'upsert_trigger',
            trigger: {
              name: '每天9点',
              type: 'schedule',
              enabled: true,
              config: { cronExpression: '0 6 * * *', zoneId: 'Asia/Shanghai' },
            },
          },
        ],
      },
      USER,
      null,
    );
    expect(confirmedRes.ok).toBe(true);
    expect(saveDraftInTx).toHaveBeenCalledTimes(1);
    expect(syncWorkflowTriggersInTx).toHaveBeenCalledTimes(1);
  });

  it('saveBlueprint 不再为无默认值必填 number/boolean 填 0/true 假值，且 dryRun 校验触发器兼容', async () => {
    const row = {
      id: WF_ID,
      name: '带必填参数',
      draftRevision: 1,
      publishedVersion: null,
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
            inputSchema: [
              { name: 'amount', label: '金额', type: 'number', required: true },
            ],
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
              inputSchema: [
                { name: 'amount', label: '金额', type: 'number', required: true },
              ],
            },
            end: { kind: 'end', outputs: [] },
          },
        },
      },
    };

    const { svc } = createAxBundle({
      workflows: { requireRow: vi.fn().mockResolvedValue(row) },
    });

    await expect(
      svc.saveBlueprint(
        {
          workflowId: WF_ID,
          expectedDraftRevision: 1,
          dryRun: true,
          blueprint: {
            name: '带必填参数',
            start: {
              inputSchema: [
                { name: 'amount', label: '金额', type: 'number', required: true },
              ],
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
    const runStep = saved.nextSteps?.find(
      (s) => s.action === 'workflow.run.execute',
    );
    expect(runStep?.suggestedInput?.input).toEqual({});
    expect(runStep?.reason).toContain('amount');
    expect(runStep?.reason).toContain('urgent');
  });

  it('幂等服务覆盖未知结果阻止二次派发、落库失败不删除占位、确定失败允许重试与对账回放（P0-2）', async () => {
    // 1. CONDUCTOR_START_UNKNOWN 后重试直接报 409，绝不二次调用 startRun
    const unknownStartRun = vi.fn().mockRejectedValue(
      new BadGatewayException({
        code: 'CONDUCTOR_START_UNKNOWN',
        message: '启动结果待核对',
        recordId: RECORD_ID,
      }),
    );
    const { svc: svcUnknown, idempStore } = createAxBundle({
      executions: { startRun: unknownStartRun, startDraftTestRun: vi.fn() },
      dbOverrides: {
        triggerTickets: [{ id: RECORD_ID, status: 'unknown', runId: null }],
      },
    });

    await expect(
      svcUnknown.executeRun(
        { workflowId: WF_ID, mode: 'production', idempotencyKey: 'k-unknown' },
        USER,
      ),
    ).rejects.toBeInstanceOf(BadGatewayException);
    expect(Array.from(idempStore.values())[0]?.status).toBe('unknown');

    await expect(
      svcUnknown.executeRun(
        { workflowId: WF_ID, mode: 'production', idempotencyKey: 'k-unknown' },
        USER,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(unknownStartRun).toHaveBeenCalledTimes(1);

    // 2. 若后续对账发现 trigger_records 已 accepted，重试直接回放原 runId 而不二次派发
    const { svc: svcReconciled } = createAxBundle({
      executions: { startRun: unknownStartRun, startDraftTestRun: vi.fn() },
      dbOverrides: {
        triggerTickets: [
          {
            id: RECORD_ID,
            workflowId: WF_ID,
            workflowVersion: 1,
            status: 'accepted',
            runId: RUN_ID,
          },
        ],
      },
    });
    // 复用同一模式先写入 unknown，再查 accepted 对账
    await expect(
      svcReconciled.executeRun(
        { workflowId: WF_ID, mode: 'production', idempotencyKey: 'k-rec' },
        USER,
      ),
    ).rejects.toBeInstanceOf(BadGatewayException);
    const reconciled = await svcReconciled.executeRun(
      { workflowId: WF_ID, mode: 'production', idempotencyKey: 'k-rec' },
      USER,
    );
    expect(reconciled.data.runId).toBe(RUN_ID);
    expect(reconciled.data.reconciledFromUnknown).toBe(true);

    // 3. 业务成功但幂等 completed 回写失败：返回成功，且重试绝不二次派发
    const okStartRun = vi.fn().mockResolvedValue({
      runId: RUN_ID,
      workflowId: WF_ID,
      workflowVersion: 1,
      conductorWorkflowId: 'cw-1',
      source: 'manual',
    });
    const { svc: svcPersistFail } = createAxBundle({
      executions: { startRun: okStartRun, startDraftTestRun: vi.fn() },
      dbOverrides: { failCompletedPersist: true },
    });
    const firstOk = await svcPersistFail.executeRun(
      { workflowId: WF_ID, mode: 'production', idempotencyKey: 'k-persist-fail' },
      USER,
    );
    expect(firstOk.data.runId).toBe(RUN_ID);
    await expect(
      svcPersistFail.executeRun(
        { workflowId: WF_ID, mode: 'production', idempotencyKey: 'k-persist-fail' },
        USER,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(okStartRun).toHaveBeenCalledTimes(1);

    // 4. 确定未送达 CONDUCTOR_START_FAILED 允许同键安全重试
    const failThenOk = vi
      .fn()
      .mockRejectedValueOnce(
        new BadGatewayException({
          code: 'CONDUCTOR_START_FAILED',
          message: '引擎未接收运行请求',
        }),
      )
      .mockResolvedValueOnce({
        runId: RUN_ID,
        workflowId: WF_ID,
        workflowVersion: 1,
        conductorWorkflowId: 'cw-1',
        source: 'manual',
      });
    const { svc: svcRetry } = createAxBundle({
      executions: { startRun: failThenOk, startDraftTestRun: vi.fn() },
    });
    await expect(
      svcRetry.executeRun(
        { workflowId: WF_ID, mode: 'production', idempotencyKey: 'k-unsent' },
        USER,
      ),
    ).rejects.toBeInstanceOf(BadGatewayException);
    const retryOk = await svcRetry.executeRun(
      { workflowId: WF_ID, mode: 'production', idempotencyKey: 'k-unsent' },
      USER,
    );
    expect(retryOk.data.runId).toBe(RUN_ID);
    expect(failThenOk).toHaveBeenCalledTimes(2);
  });

  it('workflow.run.list 查无 Run 时自动附带触发诊断，workflow.run.inspect 区分产物查询失败与 0 产物（P1-2 & P1-5）', async () => {
    const { svc: emptyRunSvc } = createAxBundle({
      triggers: {
        listRecords: vi.fn().mockResolvedValue([
          {
            id: RECORD_ID,
            workflowId: WF_ID,
            workflowName: '日报',
            triggerId: 't1',
            triggerName: '每天9点',
            runId: null,
            source: 'schedule',
            status: 'rejected',
            reason: '缺少必填输入 topic',
            input: {},
            createdAt: new Date('2026-12-28T09:00:00.000Z'),
          },
        ]),
      },
    });
    const diagList = await emptyRunSvc.listRuns({ workflowId: WF_ID }, USER);
    expect(diagList.data.total).toBe(0);
    expect((diagList.data.triggerRecords as unknown[]).length).toBe(1);
    expect(diagList.summary).toContain('1 条拒绝记录');

    // 产物查询全部失败 -> ok=false, artifactQueryStatus='failed'
    const runWithTwoAgentTasks = {
      runId: RUN_ID,
      workflowId: WF_ID,
      workflowName: '日报',
      kind: 'production',
      status: 'COMPLETED',
      output: {},
      reasonForIncompletion: null,
      startTime: 1000,
      endTime: 2000,
      pendingIntervention: null,
      tasks: [
        {
          taskId: 't-1',
          referenceTaskName: 'a1',
          taskType: 'workbench_agent',
          status: 'COMPLETED',
          startTime: 1000,
          endTime: 1500,
          reasonForIncompletion: null,
          outputData: {},
        },
        {
          taskId: 't-2',
          referenceTaskName: 'a2',
          taskType: 'workbench_agent',
          status: 'COMPLETED',
          startTime: 1500,
          endTime: 2000,
          reasonForIncompletion: null,
          outputData: {},
        },
      ],
    };

    const { svc: failedArtifactSvc } = createAxBundle({
      projection: {
        getRun: vi.fn().mockResolvedValue(runWithTwoAgentTasks),
      },
      sessionService: {
        listTaskOutputs: vi.fn().mockRejectedValue(new Error('gateway timeout')),
      },
    });
    const failedArt = await failedArtifactSvc.inspectRun(
      { runId: RUN_ID, view: 'artifacts' },
      USER,
      null,
    );
    expect(failedArt.ok).toBe(false);
    expect(failedArt.data.artifactQueryStatus).toBe('failed');
    expect(failedArt.summary).toContain('2/2 个任务失败');

    // 部分失败 -> partial_error
    const { svc: partialArtifactSvc } = createAxBundle({
      projection: {
        getRun: vi.fn().mockResolvedValue(runWithTwoAgentTasks),
      },
      sessionService: {
        listTaskOutputs: vi
          .fn()
          .mockResolvedValueOnce({
            items: [
              {
                outputId: 'out-1',
                name: '报告.xlsx',
                type: 'file',
                mimeType: 'application/octet-stream',
                sizeBytes: 1024,
              },
            ],
          })
          .mockRejectedValueOnce(new Error('timeout')),
      },
    });
    const partialArt = await partialArtifactSvc.inspectRun(
      { runId: RUN_ID, view: 'artifacts' },
      USER,
      null,
    );
    expect(partialArt.ok).toBe(true);
    expect(partialArt.data.artifactQueryStatus).toBe('partial_error');
    expect((partialArt.data.artifacts as unknown[]).length).toBe(1);
  });

  it('P0-1: processing 占位超时后严禁删除与重入，直接报 409 IDEMPOTENCY_OUTCOME_UNKNOWN', async () => {
    const startRun = vi.fn().mockResolvedValue({
      runId: RUN_ID,
      workflowId: WF_ID,
      workflowVersion: 1,
    });
    const { svc, idempStore } = createAxBundle({
      executions: { startRun, startDraftTestRun: vi.fn() },
    });

    // 预先放入一个已过期的 processing 占位（模拟慢请求仍在进行中但已过 TTL）
    const { createHash } = await import('node:crypto');
    const { stableSerialize } = await import('@workbench-workflow/contracts');
    const requestHash = createHash('sha256')
      .update(
        stableSerialize({
          workflowId: WF_ID,
          mode: 'production',
          expectedVersion: null,
          testNodeId: null,
          input: {},
        }),
      )
      .digest('hex');
    idempStore.set(`${USER.userId}:run.execute:k-proc-expired`, {
      ownerUserId: USER.userId,
      action: 'run.execute',
      idempotencyKey: 'k-proc-expired',
      requestHash,
      status: 'processing',
      responseJson: null,
      expiresAt: new Date(Date.now() - 60_000),
    });

    await expect(
      svc.executeRun(
        { workflowId: WF_ID, mode: 'production', idempotencyKey: 'k-proc-expired' },
        USER,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(startRun).not.toHaveBeenCalled();
  });

  it('P0-1: 过期 unknown 对账升级 completed 后刷新 expiresAt，连续两次重试均回放原 runId', async () => {
    const startRun = vi
      .fn()
      .mockRejectedValueOnce(
        new BadGatewayException({
          code: 'CONDUCTOR_START_UNKNOWN',
          message: '启动结果待核对',
          recordId: RECORD_ID,
        }),
      )
      .mockResolvedValue({
        runId: '55555555-5555-4555-8555-555555555555',
        workflowId: WF_ID,
        workflowVersion: 1,
      });

    const tickets = [
      {
        id: RECORD_ID,
        workflowId: WF_ID,
        workflowVersion: 1,
        status: 'accepted',
        runId: RUN_ID,
      },
    ];
    const { svc, idempStore } = createAxBundle({
      executions: { startRun, startDraftTestRun: vi.fn() },
      dbOverrides: { triggerTickets: tickets },
    });

    await expect(
      svc.executeRun(
        { workflowId: WF_ID, mode: 'production', idempotencyKey: 'k-exp-rec' },
        USER,
      ),
    ).rejects.toBeInstanceOf(BadGatewayException);

    // 模拟已过期
    for (const rec of idempStore.values()) {
      rec.expiresAt = new Date(Date.now() - 60_000);
    }

    // 首次重试：对账升级为 completed 并回放原 RUN_ID
    const firstRetry = await svc.executeRun(
      { workflowId: WF_ID, mode: 'production', idempotencyKey: 'k-exp-rec' },
      USER,
    );
    expect(firstRetry.data.runId).toBe(RUN_ID);
    expect(firstRetry.data.reconciledFromUnknown).toBe(true);

    // 紧接着第二次重试：因 expiresAt 已刷新，仍命中缓存回放原 RUN_ID，绝不二次派发
    const secondRetry = await svc.executeRun(
      { workflowId: WF_ID, mode: 'production', idempotencyKey: 'k-exp-rec' },
      USER,
    );
    expect(secondRetry.data.runId).toBe(RUN_ID);
    expect(startRun).toHaveBeenCalledTimes(1);
  });

  it('P0-2: 用户确认期间界面新增触发器导致 expectedTriggersFingerprint 失效，返回 409 TRIGGER_CONFLICT 且指纹为不可逆 SHA-256 摘要', async () => {
    const bp = blueprintToCanvasAndBusiness({
      name: '定时流程',
      nodes: [
        {
          id: 'a1',
          kind: 'agent',
          label: '处理',
          agentCode: 'collector',
          instruction: '处理',
        },
      ],
    });
    const morningTrigger = {
      id: 't-morning',
      workflowId: WF_ID,
      workflowName: '定时流程',
      name: '早上9点',
      type: 'schedule' as const,
      enabled: true,
      config: { cronExpression: '0 9 * * *', zoneId: 'Asia/Shanghai', inputMapping: {}, staticInput: {} },
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const eveningTrigger = {
      id: 't-evening',
      workflowId: WF_ID,
      workflowName: '定时流程',
      name: '晚上6点',
      type: 'schedule' as const,
      enabled: true,
      config: { cronExpression: '0 18 * * *', zoneId: 'Asia/Shanghai', inputMapping: {}, staticInput: {} },
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const listForWorkflow = vi
      .fn()
      .mockResolvedValueOnce([morningTrigger])
      .mockResolvedValueOnce([morningTrigger, eveningTrigger]);
    const saveDraftInTx = vi.fn();

    const { svc } = createAxBundle({
      workflows: {
        requireRow: vi.fn().mockResolvedValue({
          id: WF_ID,
          name: '定时流程',
          draftRevision: 2,
          publishedVersion: 1,
          canvas: bp.canvas,
          businessConfig: bp.business,
          publishedSnapshot: { canvas: bp.canvas, business: bp.business },
        }),
        saveDraftInTx,
      },
      triggers: { listForWorkflow },
      workbench: {
        listAgents: vi
          .fn()
          .mockResolvedValue([{ id: 'collector', name: '采集' }]),
      },
    });

    const preview = await svc.patchBlueprint(
      {
        workflowId: WF_ID,
        expectedDraftRevision: 2,
        operations: [
          {
            op: 'upsert_trigger',
            trigger: {
              name: '早上9点',
              type: 'schedule',
              enabled: true,
              config: { cronExpression: '0 10 * * *', zoneId: 'Asia/Shanghai' },
            },
          },
        ],
      },
      USER,
      null,
    );
    const fp = preview.data.triggersFingerprint as string;
    expect(fp).toMatch(/^[0-9a-f]{64}$/);
    expect(fp).not.toContain('Asia/Shanghai');

    // 用户等待确认期间界面新增了「晚上6点」，此时按原预览指纹确认提交必须报 409 TRIGGER_CONFLICT
    await expect(
      svc.patchBlueprint(
        {
          workflowId: WF_ID,
          expectedDraftRevision: 2,
          applyLiveTriggerChanges: true,
          expectedTriggersFingerprint: fp,
          operations: [
            {
              op: 'upsert_trigger',
              trigger: {
                name: '早上9点',
                type: 'schedule',
                enabled: true,
                config: { cronExpression: '0 10 * * *', zoneId: 'Asia/Shanghai' },
              },
            },
          ],
        },
        USER,
        null,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(saveDraftInTx).not.toHaveBeenCalled();
  });

  it('P0-3: Webhook 密钥修改触发线上确认拦截时，响应与幂等记录中均不得回显明文 secret', async () => {
    const bp = blueprintToCanvasAndBusiness({
      name: 'Webhook 流程',
      nodes: [
        {
          id: 'a1',
          kind: 'agent',
          label: '处理',
          agentCode: 'collector',
          instruction: '处理',
        },
      ],
    });
    const secret = 'whsec_super_secret_987654';
    const { svc: secretSvc, idempStore: secretIdempStore } = createAxBundle({
      workflows: {
        requireRow: vi.fn().mockResolvedValue({
          id: WF_ID,
          name: 'Webhook 流程',
          draftRevision: 2,
          publishedVersion: 1,
          canvas: bp.canvas,
          businessConfig: bp.business,
          publishedSnapshot: { canvas: bp.canvas, business: bp.business },
        }),
      },
      triggers: {
        listForWorkflow: vi.fn().mockResolvedValue([
          {
            id: 't-wh',
            workflowId: WF_ID,
            workflowName: 'Webhook 流程',
            name: '外部回调',
            type: 'webhook',
            enabled: true,
            config: { secret: 'whsec_old_secret_123456', inputMapping: {} },
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ]),
      },
      workbench: {
        listAgents: vi
          .fn()
          .mockResolvedValue([{ id: 'collector', name: '采集' }]),
      },
    });
    const secretBlocked = await secretSvc.patchBlueprint(
      {
        workflowId: WF_ID,
        expectedDraftRevision: 2,
        idempotencyKey: 'k-wh-secret',
        operations: [
          {
            op: 'upsert_trigger',
            trigger: {
              name: '外部回调',
              type: 'webhook',
              enabled: true,
              config: { secret, inputMapping: {} },
            },
          },
        ],
      },
      USER,
      null,
    );
    expect(secretBlocked.ok).toBe(false);
    expect(JSON.stringify(secretBlocked)).not.toContain(secret);
    expect(JSON.stringify(Array.from(secretIdempStore.values()))).not.toContain(
      secret,
    );
  });

  it('P1-1: listRuns 将 source 与 from/to 透传给 triggers.listRecords，按 schedule 查询不混入 manual 拒绝记录', async () => {
    const listRecords = vi.fn().mockResolvedValue([
      {
        id: RECORD_ID,
        workflowId: WF_ID,
        workflowName: '日报',
        triggerId: null,
        triggerName: null,
        runId: null,
        source: 'manual',
        status: 'rejected',
        reason: 'manual rejected',
        input: {},
        createdAt: new Date('2026-12-27T10:00:00.000Z'),
      },
    ]);
    const { svc: timeFilterSvc } = createAxBundle({
      triggers: { listRecords },
    });
    const fromIso = '2026-12-27T00:00:00.000Z';
    const toIso = '2026-12-27T23:59:59.999Z';
    const res = await timeFilterSvc.listRuns(
      { workflowId: WF_ID, source: 'schedule', from: fromIso, to: toIso },
      USER,
    );
    expect(listRecords).toHaveBeenCalledWith(
      expect.objectContaining({
        workflowId: WF_ID,
        source: 'schedule',
        from: new Date(fromIso),
        to: new Date(toIso),
      }),
      USER,
    );
    expect(res.data.triggerRecords).toEqual([]);
  });

  it('P1-2: 两个任务 1 失败 + 1 能力不可用（0 个成功）时返回 ok: false 与 artifactQueryStatus: failed', async () => {
    const { svc } = createAxBundle({
      projection: {
        getRun: vi.fn().mockResolvedValue({
          runId: RUN_ID,
          workflowId: WF_ID,
          workflowName: '日报',
          kind: 'production',
          status: 'COMPLETED',
          output: {},
          reasonForIncompletion: null,
          startTime: 1000,
          endTime: 2000,
          pendingIntervention: null,
          tasks: [
            {
              taskId: 't-1',
              referenceTaskName: 'a1',
              taskType: 'workbench_agent',
              status: 'COMPLETED',
              startTime: 1000,
              endTime: 1500,
              reasonForIncompletion: null,
              outputData: {},
            },
            {
              taskId: 't-2',
              referenceTaskName: 'a2',
              taskType: 'workbench_agent',
              status: 'COMPLETED',
              startTime: 1500,
              endTime: 2000,
              reasonForIncompletion: null,
              outputData: {},
            },
          ],
        }),
      },
      sessionService: {
        listTaskOutputs: vi
          .fn()
          .mockRejectedValueOnce(new Error('gateway timeout'))
          .mockResolvedValueOnce({
            items: [],
            available: false,
            unavailableReason: '当前平台未开放执行产物查询能力',
          }),
      },
    });
    const res = await svc.inspectRun(
      { runId: RUN_ID, view: 'artifacts' },
      USER,
      null,
    );
    expect(res.ok).toBe(false);
    expect(res.data.artifactQueryStatus).toBe('failed');
    expect(res.summary).toContain('未获取到任何有效结果');
  });

  it('P1-3: 草稿新增必填字段导致触发器不兼容时 draftReadyToPublish=false；Agent 目录不可访问时 readinessStatus=unverified', async () => {
    const bp = blueprintToCanvasAndBusiness({
      name: '就绪边界流程',
      nodes: [
        {
          id: 'a1',
          kind: 'agent',
          label: '采集',
          agentCode: 'collector',
          instruction: '采集',
        },
      ],
    });
    const draftWithRequiredParam = blueprintToCanvasAndBusiness({
      name: '就绪边界流程',
      start: {
        inputSchema: [
          { name: 'region', label: '区域', type: 'string', required: true },
        ],
      },
      nodes: [
        {
          id: 'a1',
          kind: 'agent',
          label: '采集',
          agentCode: 'collector',
          instruction: '采集 ${workflow.input.region}',
        },
      ],
    });
    const { svc: readinessEdgeSvc } = createAxBundle({
      workflows: {
        get: vi.fn().mockResolvedValue({
          id: WF_ID,
          name: '就绪边界流程',
          draftRevision: 2,
          publishedVersion: 1,
          publishedVersionLabel: '1.0.0',
          hasUnpublishedChanges: true,
          enabled: true,
          canvas: draftWithRequiredParam.canvas,
          business: draftWithRequiredParam.business,
          publishedSnapshot: { canvas: bp.canvas, business: bp.business },
        }),
        requireRow: vi.fn().mockResolvedValue({
          id: WF_ID,
          publishedSnapshot: { canvas: bp.canvas, business: bp.business },
        }),
      },
      triggers: {
        listForWorkflow: vi.fn().mockResolvedValue([
          {
            id: 't1',
            name: '每天9点',
            type: 'schedule',
            enabled: true,
            config: {
              cronExpression: '0 9 * * *',
              zoneId: 'Asia/Shanghai',
              inputMapping: {},
              staticInput: {},
            },
          },
        ]),
      },
      delegations: {
        getStatus: vi.fn().mockResolvedValue({
          delegation: { status: 'approved', expiresAt: null },
        }),
      },
      workbench: {
        listAgents: vi.fn().mockRejectedValue(new Error('catalog unreachable')),
      },
    });

    const readinessEdge = await readinessEdgeSvc.getWorkflow(
      { workflowId: WF_ID, view: 'readiness' },
      USER,
      null,
    );
    expect(readinessEdge.data.draftReadyToPublish).toBe(false);
    expect(
      (readinessEdge.data.draftIssues as Array<{ code: string }>).some(
        (i) => i.code === 'TRIGGER_INPUT_INCOMPATIBLE',
      ),
    ).toBe(true);
    expect(readinessEdge.data.readinessStatus).toBe('unverified');
    expect(readinessEdge.data.publishedReadyForAutoRun).toBe(false);
  });
});
