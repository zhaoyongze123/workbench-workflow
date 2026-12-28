import { describe, expect, it, vi } from 'vitest';
import { AxWorkflowService } from './ax-workflow.service.js';
import type { WorkflowsService } from '../workflows/workflows.service.js';
import type { TriggersService } from '../triggers/triggers.service.js';
import type { ExecutionsService } from '../executions/executions.service.js';
import type { ExecutionProjectionService } from '../executions/execution-projection.service.js';
import type { WorkbenchPort } from '../integrations/workbench/workbench.port.js';
import type { WorkflowDelegationsService } from '../workflows/workflow-delegations.service.js';

const WF_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID = '22222222-2222-4222-8222-222222222222';
const USER = {
  userId: '900000000000000002',
  username: 'admin',
  roles: [],
  authSource: 'gateway_hmac' as const,
};

describe('AxWorkflowService', () => {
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
      workflows,
      {} as TriggersService,
      {} as ExecutionsService,
      {} as ExecutionProjectionService,
      workbench,
    );

    const res = await svc.inspectContext({}, USER, null);
    expect(res.ok).toBe(true);
    expect(res.data.workflows).toHaveLength(1);
    expect(res.data.workflows[0].editorUrl).toBe(`/workflows/${WF_ID}`);
    expect(res.data.agents).toEqual([
      { agentCode: 'collector', name: '数据采集', description: '采集 Studio 数据' },
    ]);
    expect(res.data.templates.length).toBeGreaterThanOrEqual(4);
  });

  it('saveBlueprint dryRun 在变量引用错误时返回 visibleVariables 白名单与 AGENT_NOT_IN_CATALOG 警告', async () => {
    const workflows = {
      create: vi.fn(),
      saveDraft: vi.fn(),
    } as unknown as WorkflowsService;
    const workbench = {
      listAgents: vi.fn().mockResolvedValue([
        { id: 'collector', name: '采集助手', description: '' },
      ]),
    } as unknown as WorkbenchPort;

    const svc = new AxWorkflowService(
      workflows,
      {} as TriggersService,
      {} as ExecutionsService,
      {} as ExecutionProjectionService,
      workbench,
    );

    const res = await svc.saveBlueprint(
      {
        dryRun: true,
        blueprint: {
          name: '自愈测试流程',
          nodes: [
            {
              id: 'step_1',
              kind: 'agent',
              label: '采集',
              agentCode: 'collector',
              instruction: '采集资料',
              outputSchema: [{ name: 'summary', type: 'string', required: true }],
            },
            {
              id: 'step_2',
              kind: 'agent',
              label: '总结',
              agentCode: 'missing-agent',
              instruction: '引用不存在字段 ${step_1.output.wrongField}',
            },
          ],
        },
      },
      USER,
      null,
    );

    expect(res.ok).toBe(false);
    expect(res.diagnostics?.canPublish).toBe(false);
    const refError = res.diagnostics?.errors.find((e) =>
      e.message.includes('wrongField'),
    );
    expect(refError?.visibleVariables).toContain('${step_1.output.summary}');
    expect(
      res.diagnostics?.warnings.some((w) => w.code === 'AGENT_NOT_IN_CATALOG'),
    ).toBe(true);
    expect(workflows.create).not.toHaveBeenCalled();
  });

  it('publishWorkflow 在含定时触发器但未授权后台委托时提示 BACKGROUND_DELEGATION_REQUIRED', async () => {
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
      publish: vi.fn().mockResolvedValue({ version: 1, versionLabel: '1.0.0' }),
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
      workflows,
      triggers,
      {} as ExecutionsService,
      {} as ExecutionProjectionService,
      workbench,
      delegations,
    );

    const res = await svc.publishWorkflow({ workflowId: WF_ID }, USER, null);
    expect(res.ok).toBe(true);
    expect(res.data.publishedVersionLabel).toBe('1.0.0');
    expect(
      res.diagnostics?.warnings.some((w) => w.code === 'BACKGROUND_DELEGATION_REQUIRED'),
    ).toBe(true);
  });

  it('inspectRun 在 WAITING_HUMAN 状态时给出人工确认引导', async () => {
    const projection = {
      getRun: vi.fn().mockResolvedValue({
        runId: RUN_ID,
        workflowId: WF_ID,
        workflowName: '审批流程',
        kind: 'production',
        status: 'WAITING_HUMAN',
        output: null,
        reasonForIncompletion: null,
        pendingIntervention: {
          id: 'int-1',
          nodeId: 'a1',
          agentCode: 'collector',
          conversationId: 'conv-1',
          round: 1,
          question: '请选择目标部门',
          options: [{ label: '研发', value: 'rd' }],
          allowCustomInput: true,
          inputPlaceholder: null,
          status: 'pending',
        },
        tasks: [
          {
            referenceTaskName: 'a1',
            taskType: 'workbench_agent',
            status: 'IN_PROGRESS',
            reasonForIncompletion: null,
            outputData: null,
          },
        ],
      }),
    } as unknown as ExecutionProjectionService;

    const svc = new AxWorkflowService(
      {} as WorkflowsService,
      {} as TriggersService,
      {} as ExecutionsService,
      projection,
      {} as WorkbenchPort,
    );

    const res = await svc.inspectRun({ runId: RUN_ID }, USER);
    expect(res.ok).toBe(true);
    expect(res.data.status).toBe('WAITING_HUMAN');
    expect(res.nextSteps?.[0]?.reason).toContain('请选择目标部门');
  });
});
