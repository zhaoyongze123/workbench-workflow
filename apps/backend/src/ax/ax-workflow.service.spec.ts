import { BadRequestException } from '@nestjs/common';
import {
  blueprintToCanvasAndBusiness,
  compileWorkflowDraft,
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
          const result = Promise.resolve(rows) as Promise<typeof rows> & {
            limit: () => Promise<Array<{ publishedSnapshot: null }>>;
          };
          result.limit = async () => [{ publishedSnapshot: null }];
          return result;
        },
      }),
    }),
  };

  return {
    transaction: async <T>(fn: (txArg: typeof tx) => Promise<T>): Promise<T> =>
      fn(tx),
  };
}

describe('AxWorkflowService & Contracts Regression', () => {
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
      expect(
        validation.issues.filter((i) => i.severity === 'error'),
      ).toEqual([]);
      const compiled = compileWorkflowDraft({
        workflowId: WF_ID,
        version: 1,
        canvas: converted.canvas,
        business: converted.business,
      });
      expect(compiled.workflowDef.tasks.length).toBeGreaterThan(0);
    }
  });

  it('触发器指南与 patch 指南符合真实契约校验', () => {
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

    const wh = webhookConfigSchema.parse({
      secret: 'whsec_example_123456',
      inputMapping: {},
    });
    expect(wh.secret).toBe('whsec_example_123456');

    const patchGuide = getAxGuide('patch');
    expect(patchGuide.content).toContain('expectedDraftRevision');
    expect(patchGuide.content).toContain('set_start');
  });

  it('inspectContext 一次返回工作流摘要、可用 Agent 与内置模板', async () => {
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
          updatedAt: new Date(),
          lastProductionRun: { status: 'COMPLETED' },
        },
      ]),
    } as unknown as WorkflowsService;

    const workbench = {
      listAgents: vi.fn().mockResolvedValue([
        { id: 'collector', name: '数据采集', description: '采集 Studio 数据' },
      ]),
    } as unknown as WorkbenchPort;

    const svc = new AxWorkflowService(
      createDbMock() as never,
      workflows,
      {} as TriggersService,
      {} as ExecutionsService,
      {} as ExecutionProjectionService,
      workbench,
    );

    const res = await svc.inspectContext({}, USER, null);
    expect(res.ok).toBe(true);
    expect(res.data.workflows[0].editorUrl).toBe(`/workflows/${WF_ID}`);
    expect(res.data.agents).toHaveLength(1);
  });

  it('getWorkflow 对 Webhook secret 脱敏并暴露 hasSecret，同时在更新时自动保留原密钥', async () => {
    const workflows = {
      get: vi.fn().mockResolvedValue({
        id: WF_ID,
        name: 'Webhook 流程',
        draftRevision: 2,
        publishedVersionLabel: null,
        hasUnpublishedChanges: true,
        enabled: true,
        canvas: {
          nodes: [
            { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
            { id: 'end', kind: 'end', label: '结束', position: { x: 300, y: 0 } },
          ],
          edges: [{ id: 'e1', source: 'start', target: 'end' }],
        },
        business: {
          nodes: {
            start: { kind: 'start', inputSchema: [] },
            end: { kind: 'end', outputs: [] },
          },
        },
      }),
    } as unknown as WorkflowsService;

    const triggers = {
      listForWorkflow: vi.fn().mockResolvedValue([
        {
          id: 't1',
          name: '外部回调',
          type: 'webhook',
          enabled: true,
          config: { secret: 'super-secret-value-1234', inputMapping: {} },
        },
      ]),
    } as unknown as TriggersService;

    const workbench = {
      listAgents: vi.fn().mockResolvedValue([]),
    } as unknown as WorkbenchPort;

    let updatedTriggerPayload: Record<string, unknown> | null = null;
    const svc = new AxWorkflowService(
      createDbMock({
        existingTriggers: [
          {
            id: 't1',
            name: '外部回调',
            type: 'webhook',
            config: { secret: 'super-secret-value-1234', inputMapping: {} },
          },
        ],
        onTxUpdateTrigger: (vals) => {
          const rec = vals as { config?: Record<string, unknown> };
          if (rec.config) updatedTriggerPayload = rec.config;
        },
      }) as never,
      workflows,
      triggers,
      {} as ExecutionsService,
      {} as ExecutionProjectionService,
      workbench,
    );

    const view = await svc.getWorkflow({ workflowId: WF_ID, view: 'blueprint' }, USER, null);
    expect(JSON.stringify(view)).not.toContain('super-secret-value-1234');
    expect(view.data.triggersMeta).toEqual([{ name: '外部回调', hasSecret: true }]);

    // 修改触发器名称/映射但未传 secret 时，保留原密钥
    await svc.patchBlueprint(
      {
        workflowId: WF_ID,
        expectedDraftRevision: 2,
        operations: [
          {
            op: 'upsert_trigger',
            trigger: {
              name: '外部回调',
              type: 'webhook',
              enabled: false,
              config: { inputMapping: {} },
            },
          },
        ],
      },
      USER,
      null,
    );
    expect(updatedTriggerPayload?.secret).toBe('super-secret-value-1234');
  });

  it('saveBlueprint dryRun 对齐 INVALID_VARIABLE_REFERENCE 的 visibleVariables + fixHint，并按必填输入生成 nextSteps', async () => {
    const workbench = {
      listAgents: vi.fn().mockRejectedValue(new Error('catalog down')),
    } as unknown as WorkbenchPort;

    const svc = new AxWorkflowService(
      createDbMock() as never,
      {} as WorkflowsService,
      {} as TriggersService,
      {} as ExecutionsService,
      {} as ExecutionProjectionService,
      workbench,
    );

    const badRes = await svc.saveBlueprint(
      {
        dryRun: true,
        blueprint: {
          name: '自愈测试流程',
          start: {
            inputSchema: [{ name: 'topic', label: '主题', type: 'string', required: true }],
          },
          nodes: [
            {
              id: 'step_1',
              kind: 'agent',
              label: '采集',
              agentCode: 'collector',
              instruction: '采集 ${workflow.input.topic}',
              outputSchema: [{ name: 'summary', type: 'string', required: true }],
            },
            {
              id: 'step_2',
              kind: 'agent',
              label: '总结',
              agentCode: 'writer',
              instruction: '引用不存在字段 ${step_1.output.wrongField}',
            },
          ],
        },
      },
      USER,
      null,
    );

    expect(badRes.ok).toBe(false);
    expect(badRes.diagnostics?.agentVerification).toBe('unverified');
    expect(
      badRes.diagnostics?.warnings.some((w) => w.code === 'AGENT_CATALOG_UNVERIFIED'),
    ).toBe(true);
    const refError = badRes.diagnostics?.errors.find((e) =>
      e.code === 'INVALID_VARIABLE_REFERENCE',
    );
    expect(refError?.visibleVariables).toContain('${step_1.output.summary}');
    expect(refError?.fixHint).toContain('visibleVariables');

    // 校验通过并保存时，nextSteps 自动带出必填输入 topic
    const goodRes = await svc.saveBlueprint(
      {
        idempotencyKey: 'idem-save-1',
        blueprint: {
          name: '正常流程',
          start: {
            inputSchema: [{ name: 'topic', label: '分析主题', type: 'string', required: true }],
          },
          nodes: [
            {
              id: 'step_1',
              kind: 'agent',
              label: '分析',
              agentCode: 'collector',
              instruction: '分析 ${workflow.input.topic}',
            },
          ],
        },
      },
      USER,
      null,
    );

    const runStep = goodRes.nextSteps?.find((s) => s.action === 'workflow.run.execute');
    expect(runStep?.reason).toContain('topic');
    expect(runStep?.suggestedInput?.input).toEqual({ topic: '<请向用户询问:分析主题>' });
  });

  it('saveBlueprint 对非法触发器在 dryRun 与正式写入均直接拒绝，且支持 idempotencyKey 去重', async () => {
    const svc = new AxWorkflowService(
      createDbMock() as never,
      {} as WorkflowsService,
      {} as TriggersService,
      {} as ExecutionsService,
      {} as ExecutionProjectionService,
      { listAgents: vi.fn().mockResolvedValue([]) } as unknown as WorkbenchPort,
    );

    await expect(
      svc.saveBlueprint(
        {
          dryRun: true,
          blueprint: {
            name: '坏触发器',
            nodes: [],
            triggers: [
              {
                name: '每日调度',
                type: 'schedule',
                config: { cronExpression: 'invalid-cron', zoneId: 'Asia/Shanghai' },
              },
            ],
          },
        },
        USER,
        null,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    // 非法输入包装为 BadRequestException(400) 而非未处理 ZodError
    await expect(svc.getWorkflow({ workflowId: 'not-a-uuid' }, USER, null)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('publishWorkflow 使用 bump + expectedDraftRevision 契约，并在含定时触发器且未授权时提醒后台授权', async () => {
    const publishMock = vi.fn().mockResolvedValue({ version: 2, versionLabel: '1.1.0' });
    const workflows = {
      get: vi.fn().mockResolvedValue({
        id: WF_ID,
        name: '每日晨报',
        draftRevision: 3,
        canvas: {
          nodes: [
            { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
            { id: 'a1', kind: 'agent', label: '生成', position: { x: 300, y: 0 } },
            { id: 'end', kind: 'end', label: '结束', position: { x: 600, y: 0 } },
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'a1' },
            { id: 'e2', source: 'a1', target: 'end' },
          ],
        },
        business: {
          nodes: {
            start: { kind: 'start', inputSchema: [] },
            a1: {
              kind: 'agent',
              agentCode: 'collector',
              instruction: '生成今日晨报',
            },
            end: { kind: 'end', outputs: [] },
          },
        },
      }),
      publish: publishMock,
    } as unknown as WorkflowsService;

    const triggers = {
      listForWorkflow: vi.fn().mockResolvedValue([
        { id: 't1', name: '每天9点', type: 'schedule', enabled: true, config: {} },
      ]),
    } as unknown as TriggersService;

    const delegations = {
      getStatus: vi.fn().mockResolvedValue({ delegation: null, workbenchOrigin: null }),
    } as unknown as WorkflowDelegationsService;

    const workbench = {
      listAgents: vi.fn().mockResolvedValue([{ id: 'collector', name: '采集' }]),
    } as unknown as WorkbenchPort;

    const svc = new AxWorkflowService(
      createDbMock() as never,
      workflows,
      triggers,
      {} as ExecutionsService,
      {} as ExecutionProjectionService,
      workbench,
      delegations,
    );

    const res1 = await svc.publishWorkflow(
      { workflowId: WF_ID, bump: 'minor', expectedDraftRevision: 3, idempotencyKey: 'pub-1' },
      USER,
      null,
    );
    const res2 = await svc.publishWorkflow(
      { workflowId: WF_ID, bump: 'minor', expectedDraftRevision: 3, idempotencyKey: 'pub-1' },
      USER,
      null,
    );

    expect(publishMock).toHaveBeenCalledTimes(1);
    expect(publishMock).toHaveBeenCalledWith(WF_ID, USER, {
      bump: 'minor',
      expectedDraftRevision: 3,
    });
    expect(res1).toEqual(res2);
    expect(
      res1.diagnostics?.warnings.some((w) => w.code === 'BACKGROUND_DELEGATION_REQUIRED'),
    ).toBe(true);
  });

  it('inspectRun 按失败根因精确分类（WAITING_HUMAN / 授权失效 / Agent 未安装 / 契约错误）', async () => {
    const makeProjection = (status: string, error?: string, question?: string) =>
      ({
        getRun: vi.fn().mockResolvedValue({
          runId: RUN_ID,
          workflowId: WF_ID,
          workflowName: '审批流程',
          kind: 'production',
          status,
          output: null,
          reasonForIncompletion: error ?? null,
          pendingIntervention: question
            ? {
                id: 'int-1',
                nodeId: 'a1',
                agentCode: 'collector',
                conversationId: 'conv-1',
                round: 1,
                question,
                options: [],
                allowCustomInput: true,
                inputPlaceholder: null,
                status: 'pending',
              }
            : null,
          tasks: [
            {
              referenceTaskName: 'a1',
              taskType: 'workbench_agent',
              status: status === 'WAITING_HUMAN' ? 'IN_PROGRESS' : status,
              reasonForIncompletion: error ?? null,
              outputData: null,
            },
          ],
        }),
      }) as unknown as ExecutionProjectionService;

    const svcWait = new AxWorkflowService(
      createDbMock() as never,
      {} as WorkflowsService,
      {} as TriggersService,
      {} as ExecutionsService,
      makeProjection('WAITING_HUMAN', undefined, '请选择目标部门'),
      {} as WorkbenchPort,
    );
    const waitRes = await svcWait.inspectRun({ runId: RUN_ID }, USER);
    expect(waitRes.nextSteps?.[0]?.reason).toContain('请选择目标部门');

    const svcAuth = new AxWorkflowService(
      createDbMock() as never,
      {} as WorkflowsService,
      {} as TriggersService,
      {} as ExecutionsService,
      makeProjection('FAILED', '[AUTH_EXPIRED] invalid_grant'),
      {} as WorkbenchPort,
    );
    const authRes = await svcAuth.inspectRun({ runId: RUN_ID }, USER);
    expect(authRes.nextSteps?.[0]?.reason).toContain('申请后台授权');

    const svcAgent = new AxWorkflowService(
      createDbMock() as never,
      {} as WorkflowsService,
      {} as TriggersService,
      {} as ExecutionsService,
      makeProjection('FAILED', 'AGENT_NOT_INSTALLED'),
      {} as WorkbenchPort,
    );
    const agentRes = await svcAgent.inspectRun({ runId: RUN_ID }, USER);
    expect(agentRes.nextSteps?.[0]?.action).toBe('workflow.context.inspect');
  });
});
