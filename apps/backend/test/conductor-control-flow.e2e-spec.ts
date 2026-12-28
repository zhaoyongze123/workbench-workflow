import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { WorkbenchError } from '@basilos-ai/workbench-sdk';
import { eq } from 'drizzle-orm';
import type { AddressInfo, Server } from 'node:net';
import request from 'supertest';
import { App } from 'supertest/types.js';
import type {
  EditorCanvasDocument,
  WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { DATABASE, type Database } from '../src/common/database/database.module.js';
import { workflowRunSessions } from '../src/common/database/schema.js';
import {
  WORKBENCH_PORT,
  type AgentExecutionHandle,
  type AgentExecutionRequest,
  type AgentExecutionResult,
  type AgentSummary,
  type WorkbenchPort,
} from '../src/integrations/workbench/workbench.port.js';

interface RecordedAgentCall {
  agentId: string;
  instruction: string;
  upstreamHandoff?: Record<string, unknown>;
  input?: Record<string, unknown>;
  session?: 'isolated' | 'run';
  sessionId?: string;
  idempotencyKey?: string;
}

class StubWorkbenchPort implements WorkbenchPort {
  readonly calls: RecordedAgentCall[] = [];
  private readonly executions = new Map<string, AgentExecutionResult>();
  private counter = 0;
  private handler: (
    req: AgentExecutionRequest,
    callIndexForAgent: number,
  ) => Record<string, unknown> = () => ({ ok: true });

  reset(
    handler: (
      req: AgentExecutionRequest,
      callIndexForAgent: number,
    ) => Record<string, unknown>,
  ): void {
    this.calls.length = 0;
    this.executions.clear();
    this.counter = 0;
    this.handler = handler;
  }

  async listAgents(): Promise<AgentSummary[]> {
    return [
      { id: 'vip-agent', name: 'VIP Agent' },
      { id: 'normal-agent', name: 'Normal Agent' },
      { id: 'summary-agent', name: 'Summary Agent' },
      { id: 'pricing-calc', name: 'Pricing Calc' },
      { id: 'compliance-reviewer', name: 'Compliance Reviewer' },
      { id: 'approval-notifier', name: 'Approval Notifier' },
      { id: 'item-agent', name: 'Item Agent' },
      { id: 'finance-agent', name: 'Finance Agent' },
      { id: 'legal-agent', name: 'Legal Agent' },
      { id: 'after-human-agent', name: 'After Human Agent' },
    ];
  }

  async getAgent(agentId: string): Promise<AgentSummary | null> {
    const list = await this.listAgents();
    return list.find((item) => item.id === agentId) ?? null;
  }

  async executeAgent(
    req: AgentExecutionRequest,
  ): Promise<AgentExecutionHandle> {
    this.counter += 1;
    const executionId = `stub-exec-${this.counter}`;
    const priorForAgent = this.calls.filter(
      (c) => c.agentId === req.agentId,
    ).length;
    this.calls.push({
      agentId: req.agentId,
      instruction: req.instruction,
      upstreamHandoff: req.upstreamHandoff,
      input: req.input,
      session: req.session,
      sessionId: req.sessionId,
      idempotencyKey: req.idempotencyKey,
    });
    const output = this.handler(req, priorForAgent);
    this.executions.set(executionId, {
      executionId,
      status: 'succeeded',
      output,
    });
    return {
      executionId,
      sessionId: req.sessionId ?? `stub-session-${req.agentId}`,
    };
  }

  async getExecution(executionId: string): Promise<AgentExecutionResult> {
    const res = this.executions.get(executionId);
    if (!res) {
      return { executionId, status: 'failed', error: 'Execution not found' };
    }
    return res;
  }

  async cancelExecution(executionId: string): Promise<void> {
    this.executions.set(executionId, {
      executionId,
      status: 'cancelled',
    });
  }
}

interface RunTaskView {
  taskId: string;
  referenceTaskName: string;
  taskType: string;
  status: string;
  inputData?: Record<string, unknown>;
  outputData?: Record<string, unknown> | null;
  reasonForIncompletion?: string | null;
}

interface RunViewResponse {
  runId: string;
  status: string;
  output: Record<string, unknown> | null;
  reasonForIncompletion: string | null;
  tasks: RunTaskView[];
}

const TERMINAL_STATUSES = new Set([
  'COMPLETED',
  'FAILED',
  'TERMINATED',
  'TIMED_OUT',
  'CANCELLED',
  'CANCELED',
]);

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForRun(
  app: INestApplication<App>,
  runId: string,
  predicate: (run: RunViewResponse) => boolean,
  timeoutMs = 25_000,
): Promise<RunViewResponse> {
  const deadline = Date.now() + timeoutMs;
  let lastRun: RunViewResponse | null = null;
  while (Date.now() < deadline) {
    const res = await request(app.getHttpServer())
      .get(`/api/runs/${runId}`)
      .expect(200);
    lastRun = res.body as RunViewResponse;
    if (predicate(lastRun)) {
      return lastRun;
    }
    await sleep(250);
  }
  throw new Error(
    `等待 Run ${runId} 超时（${timeoutMs}ms），最后状态: ${JSON.stringify(lastRun, null, 2)}`,
  );
}

async function createAndPublishWorkflow(
  app: INestApplication<App>,
  payload: {
    name: string;
    canvas: EditorCanvasDocument;
    business: WorkbenchBusinessConfig;
  },
): Promise<string> {
  const createRes = await request(app.getHttpServer())
    .post('/api/workflows')
    .send(payload);
  if (createRes.status !== 201) {
    throw new Error(
      `POST /api/workflows failed (${createRes.status}): ${JSON.stringify(createRes.body)}`,
    );
  }
  const workflowId = (createRes.body as { id: string }).id;
  const pubRes = await request(app.getHttpServer()).post(
    `/api/workflows/${workflowId}/publish`,
  );
  if (pubRes.status !== 201) {
    throw new Error(
      `POST /api/workflows/${workflowId}/publish failed (${pubRes.status}): ${JSON.stringify(pubRes.body)}`,
    );
  }
  return workflowId;
}

async function startWorkflowRun(
  app: INestApplication<App>,
  workflowId: string,
  input: Record<string, unknown>,
): Promise<string> {
  const res = await request(app.getHttpServer())
    .post(`/api/workflows/${workflowId}/runs`)
    .send({ input })
    .expect(201);
  return (res.body as { runId: string }).runId;
}

async function deleteWorkflowQuietly(
  app: INestApplication<App>,
  workflowId: string | null,
): Promise<void> {
  if (!workflowId) return;
  await request(app.getHttpServer()).delete(`/api/workflows/${workflowId}`);
}

describe('Conductor 控制流真实端到端回归测试', () => {
  let app: INestApplication<App>;
  let baseUrl: string;
  let prevDevBypass: string | undefined;
  const stubWorkbench = new StubWorkbenchPort();

  beforeAll(async () => {
    prevDevBypass = process.env.WORKBENCH_DEV_AUTH_BYPASS;
    process.env.WORKBENCH_DEV_AUTH_BYPASS = 'true';

    const conductorUrl =
      process.env.CONDUCTOR_URL?.trim() || 'http://localhost:8080';
    const healthRes = await fetch(`${conductorUrl}/health`);
    if (!healthRes.ok) {
      throw new Error(
        `Conductor 未就绪 (${conductorUrl}/health -> ${healthRes.status})`,
      );
    }

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(WORKBENCH_PORT)
      .useValue(stubWorkbench)
      .compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
    await app.listen(0, '127.0.0.1');
    const addr = (app.getHttpServer() as Server).address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  }, 30_000);

  beforeEach(() => {
    stubWorkbench.reset(() => ({ ok: true }));
  });

  afterAll(async () => {
    if (prevDevBypass === undefined) {
      delete process.env.WORKBENCH_DEV_AUTH_BYPASS;
    } else {
      process.env.WORKBENCH_DEV_AUTH_BYPASS = prevDevBypass;
    }
    if (app) {
      await app.close();
    }
  }, 15_000);

  it(
    '用例 1：条件分支与输出映射（SWITCH + SET_VARIABLE）命中分支与默认分支均正确执行',
    async () => {
      let workflowId: string | null = null;
      stubWorkbench.reset((req) => {
        if (req.agentId === 'vip-agent') {
          return { vipNote: 'vip-fast-track' };
        }
        if (req.agentId === 'normal-agent') {
          return { normalNote: 'standard-queue' };
        }
        if (req.agentId === 'summary-agent') {
          return { report: `done:${String(req.input?.decisionNote ?? '')}` };
        }
        return {};
      });

      try {
        const canvas: EditorCanvasDocument = {
          nodes: [
            { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
            { id: 'cond_1', kind: 'condition', label: '等级分流', position: { x: 120, y: 0 } },
            { id: 'vip_agent', kind: 'agent', label: 'VIP 处理', position: { x: 260, y: -60 } },
            { id: 'normal_agent', kind: 'agent', label: '普通处理', position: { x: 260, y: 60 } },
            { id: 'summary_agent', kind: 'agent', label: '汇总', position: { x: 420, y: 0 } },
            { id: 'end', kind: 'end', label: '结束', position: { x: 560, y: 0 } },
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'cond_1' },
            { id: 'e2', source: 'cond_1', target: 'vip_agent', sourceHandle: 'vip' },
            { id: 'e3', source: 'cond_1', target: 'normal_agent', sourceHandle: 'normal' },
            { id: 'e4', source: 'vip_agent', target: 'summary_agent' },
            { id: 'e5', source: 'normal_agent', target: 'summary_agent' },
            { id: 'e6', source: 'summary_agent', target: 'end' },
          ],
        };
        const business: WorkbenchBusinessConfig = {
          nodes: {
            start: {
              kind: 'start',
              inputSchema: [{ name: 'tier', type: 'string', required: true }],
            },
            cond_1: {
              kind: 'condition',
              defaultBranchId: 'normal',
              branches: [
                {
                  id: 'vip',
                  label: 'VIP 分支',
                  rule: {
                    combinator: 'all',
                    conditions: [
                      {
                        left: { kind: 'workflowInput', path: ['tier'] },
                        operator: 'eq',
                        right: { kind: 'literal', value: 'vip' },
                      },
                    ],
                  },
                  outputMappings: [
                    {
                      name: 'decisionNote',
                      label: '分流结论',
                      type: 'string',
                      value: '${vip_agent.output.vipNote}',
                    },
                  ],
                },
                {
                  id: 'normal',
                  label: '默认分支',
                  rule: {
                    combinator: 'any',
                    conditions: [
                      { left: { kind: 'literal', value: '1' }, operator: 'isNotEmpty' },
                    ],
                  },
                  outputMappings: [
                    {
                      name: 'decisionNote',
                      label: '分流结论',
                      type: 'string',
                      value: '${normal_agent.output.normalNote}',
                    },
                  ],
                },
              ],
            },
            vip_agent: {
              kind: 'agent',
              agentCode: 'vip-agent',
              instruction: '处理 VIP ${workflow.input.tier}',
              outputSchema: [{ name: 'vipNote', type: 'string', required: true }],
            },
            normal_agent: {
              kind: 'agent',
              agentCode: 'normal-agent',
              instruction: '处理普通 ${workflow.input.tier}',
              outputSchema: [{ name: 'normalNote', type: 'string', required: true }],
            },
            summary_agent: {
              kind: 'agent',
              agentCode: 'summary-agent',
              instruction: '汇总 ${cond_1.output.decisionNote}',
              inputs: { decisionNote: '${cond_1.output.decisionNote}' },
              outputSchema: [{ name: 'report', type: 'string', required: true }],
            },
            end: {
              kind: 'end',
              outputs: [
                { name: 'decisionNote', value: '${cond_1.output.decisionNote}' },
                { name: 'report', value: '${summary_agent.output.report}' },
              ],
            },
          },
        };

        workflowId = await createAndPublishWorkflow(app, {
          name: `e2e-switch-${Date.now()}`,
          canvas,
          business,
        });

        const vipRunId = await startWorkflowRun(app, workflowId, { tier: 'vip' });
        const vipRun = await waitForRun(app, vipRunId, (r) =>
          TERMINAL_STATUSES.has(r.status),
        );
        expect(vipRun.status).toBe('COMPLETED');
        expect(vipRun.output).toEqual({
          decisionNote: 'vip-fast-track',
          report: 'done:vip-fast-track',
        });
        expect(stubWorkbench.calls.map((c) => c.agentId)).toEqual([
          'vip-agent',
          'summary-agent',
        ]);

        stubWorkbench.calls.length = 0;
        const normalRunId = await startWorkflowRun(app, workflowId, {
          tier: 'standard',
        });
        const normalRun = await waitForRun(app, normalRunId, (r) =>
          TERMINAL_STATUSES.has(r.status),
        );
        expect(normalRun.status).toBe('COMPLETED');
        expect(normalRun.output).toEqual({
          decisionNote: 'standard-queue',
          report: 'done:standard-queue',
        });
        expect(stubWorkbench.calls.map((c) => c.agentId)).toEqual([
          'normal-agent',
          'summary-agent',
        ]);
      } finally {
        await deleteWorkflowQuietly(app, workflowId);
      }
    },
    35_000,
  );

  it(
    '用例 2：多 Agent 动态条件循环 + 跨轮变量传递（DO_WHILE + INLINE graaljs + SET_VARIABLE）',
    async () => {
      let workflowId: string | null = null;
      stubWorkbench.reset((req, callIdx) => {
        if (req.agentId === 'pricing-calc') {
          if (callIdx === 0) {
            return { finalAmount: 100, planSummary: 'draft-v1' };
          }
          return { finalAmount: 120, planSummary: 'draft-v2' };
        }
        if (req.agentId === 'compliance-reviewer') {
          if (callIdx === 0) {
            return { approved: false, feedback: 'margin-too-low' };
          }
          return { approved: true, feedback: 'ok-v2' };
        }
        if (req.agentId === 'approval-notifier') {
          return {
            notice: `notified:${String(req.input?.finalAmount ?? '')}:${String(req.input?.reviewSummary ?? '')}`,
          };
        }
        return {};
      });

      try {
        const canvas: EditorCanvasDocument = {
          nodes: [
            { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
            { id: 'loop_review', kind: 'loop', label: '计算与审核循环', position: { x: 100, y: 0 } },
            { id: 'calc_agent', kind: 'agent', label: '计算 Agent', position: { x: 180, y: 0 }, parentId: 'loop_review' },
            { id: 'review_agent', kind: 'agent', label: '审核 Agent', position: { x: 260, y: 0 }, parentId: 'loop_review' },
            { id: 'notify_agent', kind: 'agent', label: '通知 Agent', position: { x: 360, y: 0 } },
            { id: 'end', kind: 'end', label: '结束', position: { x: 460, y: 0 } },
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'loop_review' },
            { id: 'e2', source: 'loop_review', target: 'calc_agent', sourceHandle: 'body' },
            { id: 'e3', source: 'calc_agent', target: 'review_agent' },
            { id: 'e4', source: 'review_agent', target: 'loop_review' },
            { id: 'e5', source: 'loop_review', target: 'notify_agent', sourceHandle: 'next' },
            { id: 'e6', source: 'notify_agent', target: 'end' },
          ],
        };
        const business: WorkbenchBusinessConfig = {
          nodes: {
            start: {
              kind: 'start',
              inputSchema: [{ name: 'basePrice', type: 'number', required: true }],
            },
            loop_review: {
              kind: 'loop',
              mode: 'condition',
              maxIterations: 4,
              onMaxIterationsExceeded: 'fail',
              variables: [
                {
                  name: 'prevResult',
                  label: '上轮结果',
                  type: 'string',
                  initialValue: '',
                  updateValue: '${calc_agent.output.planSummary}',
                },
                {
                  name: 'reviewFeedback',
                  label: '审核意见',
                  type: 'string',
                  initialValue: '',
                  updateValue: '${review_agent.output.feedback}',
                },
              ],
              exitCondition: {
                combinator: 'all',
                conditions: [
                  {
                    left: { kind: 'nodeOutput', nodeId: 'review_agent', path: ['approved'] },
                    operator: 'eq',
                    right: { kind: 'literal', value: true },
                  },
                ],
              },
              outputMappings: [
                {
                  name: 'finalAmount',
                  label: '最终金额',
                  type: 'number',
                  value: '${calc_agent.output.finalAmount}',
                },
                {
                  name: 'reviewSummary',
                  label: '审核结论',
                  type: 'string',
                  value: '${review_agent.output.feedback}',
                },
              ],
            },
            calc_agent: {
              kind: 'agent',
              agentCode: 'pricing-calc',
              instruction:
                '原价 ${workflow.input.basePrice} 上轮 ${loop_review.vars.prevResult} 反馈 ${loop_review.vars.reviewFeedback}',
              inputs: {
                basePrice: '${workflow.input.basePrice}',
                prevResult: '${loop_review.vars.prevResult}',
                reviewFeedback: '${loop_review.vars.reviewFeedback}',
              },
              outputSchema: [
                { name: 'finalAmount', type: 'number', required: true },
                { name: 'planSummary', type: 'string', required: true },
              ],
            },
            review_agent: {
              kind: 'agent',
              agentCode: 'compliance-reviewer',
              instruction: '审核 ${calc_agent.output.finalAmount}',
              inputs: { finalAmount: '${calc_agent.output.finalAmount}' },
              outputSchema: [
                { name: 'approved', type: 'boolean', required: true },
                { name: 'feedback', type: 'string', required: true },
              ],
            },
            notify_agent: {
              kind: 'agent',
              agentCode: 'approval-notifier',
              instruction: '通知 ${loop_review.output.finalAmount}',
              inputs: {
                finalAmount: '${loop_review.output.finalAmount}',
                reviewSummary: '${loop_review.output.reviewSummary}',
              },
              outputSchema: [{ name: 'notice', type: 'string', required: true }],
            },
            end: {
              kind: 'end',
              outputs: [
                { name: 'finalAmount', value: '${loop_review.output.finalAmount}' },
                { name: 'notice', value: '${notify_agent.output.notice}' },
              ],
            },
          },
        };

        workflowId = await createAndPublishWorkflow(app, {
          name: `e2e-loop-cond-${Date.now()}`,
          canvas,
          business,
        });
        const runId = await startWorkflowRun(app, workflowId, { basePrice: 80 });
        const run = await waitForRun(app, runId, (r) =>
          TERMINAL_STATUSES.has(r.status),
        );

        expect(run.status).toBe('COMPLETED');
        const calcCalls = stubWorkbench.calls.filter(
          (c) => c.agentId === 'pricing-calc',
        );
        expect(calcCalls).toHaveLength(2);
        expect(calcCalls[0].input).toMatchObject({
          basePrice: 80,
          prevResult: '',
          reviewFeedback: '',
        });
        expect(calcCalls[1].input).toMatchObject({
          basePrice: 80,
          prevResult: 'draft-v1',
          reviewFeedback: 'margin-too-low',
        });

        expect(run.output).toEqual({
          finalAmount: 120,
          notice: 'notified:120:ok-v2',
        });
      } finally {
        await deleteWorkflowQuietly(app, workflowId);
      }
    },
    35_000,
  );

  it(
    '用例 3：动态条件循环超限终止（onMaxIterationsExceeded=fail -> SWITCH + TERMINATE）',
    async () => {
      let workflowId: string | null = null;
      stubWorkbench.reset((req) => {
        if (req.agentId === 'pricing-calc') {
          return { finalAmount: 90, planSummary: 'always-low' };
        }
        if (req.agentId === 'compliance-reviewer') {
          return { approved: false, feedback: 'always-reject' };
        }
        return { notice: 'should-not-run' };
      });

      try {
        const canvas: EditorCanvasDocument = {
          nodes: [
            { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
            { id: 'loop_review', kind: 'loop', label: '循环', position: { x: 100, y: 0 } },
            { id: 'calc_agent', kind: 'agent', label: '计算', position: { x: 180, y: 0 }, parentId: 'loop_review' },
            { id: 'review_agent', kind: 'agent', label: '审核', position: { x: 260, y: 0 }, parentId: 'loop_review' },
            { id: 'notify_agent', kind: 'agent', label: '通知', position: { x: 360, y: 0 } },
            { id: 'end', kind: 'end', label: '结束', position: { x: 460, y: 0 } },
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'loop_review' },
            { id: 'e2', source: 'loop_review', target: 'calc_agent', sourceHandle: 'body' },
            { id: 'e3', source: 'calc_agent', target: 'review_agent' },
            { id: 'e4', source: 'review_agent', target: 'loop_review' },
            { id: 'e5', source: 'loop_review', target: 'notify_agent', sourceHandle: 'next' },
            { id: 'e6', source: 'notify_agent', target: 'end' },
          ],
        };
        const business: WorkbenchBusinessConfig = {
          nodes: {
            start: {
              kind: 'start',
              inputSchema: [{ name: 'basePrice', type: 'number', required: true }],
            },
            loop_review: {
              kind: 'loop',
              mode: 'condition',
              maxIterations: 2,
              onMaxIterationsExceeded: 'fail',
              exitCondition: {
                combinator: 'all',
                conditions: [
                  {
                    left: { kind: 'nodeOutput', nodeId: 'review_agent', path: ['approved'] },
                    operator: 'eq',
                    right: { kind: 'literal', value: true },
                  },
                ],
              },
            },
            calc_agent: {
              kind: 'agent',
              agentCode: 'pricing-calc',
              instruction: '计算 ${workflow.input.basePrice}',
              outputSchema: [
                { name: 'finalAmount', type: 'number', required: true },
                { name: 'planSummary', type: 'string', required: true },
              ],
            },
            review_agent: {
              kind: 'agent',
              agentCode: 'compliance-reviewer',
              instruction: '审核 ${calc_agent.output.finalAmount}',
              outputSchema: [
                { name: 'approved', type: 'boolean', required: true },
                { name: 'feedback', type: 'string', required: true },
              ],
            },
            notify_agent: {
              kind: 'agent',
              agentCode: 'approval-notifier',
              instruction: '通知',
              outputSchema: [{ name: 'notice', type: 'string', required: true }],
            },
            end: {
              kind: 'end',
              outputs: [{ name: 'notice', value: '${notify_agent.output.notice}' }],
            },
          },
        };

        workflowId = await createAndPublishWorkflow(app, {
          name: `e2e-loop-exceed-${Date.now()}`,
          canvas,
          business,
        });
        const runId = await startWorkflowRun(app, workflowId, { basePrice: 80 });
        const run = await waitForRun(app, runId, (r) =>
          TERMINAL_STATUSES.has(r.status),
        );

        expect(run.status).toBe('FAILED');
        expect(
          stubWorkbench.calls.filter((c) => c.agentId === 'pricing-calc'),
        ).toHaveLength(2);
        expect(
          stubWorkbench.calls.filter((c) => c.agentId === 'approval-notifier'),
        ).toHaveLength(0);
      } finally {
        await deleteWorkflowQuietly(app, workflowId);
      }
    },
    35_000,
  );

  it(
    '用例 4：列表循环（mode=collection）按集合元素逐项执行并传入 loopItem/loopIndex',
    async () => {
      let workflowId: string | null = null;
      stubWorkbench.reset((req) => ({
        processed: String(req.input?.item ?? ''),
      }));

      try {
        const canvas: EditorCanvasDocument = {
          nodes: [
            { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
            { id: 'loop_items', kind: 'loop', label: '列表循环', position: { x: 120, y: 0 } },
            { id: 'item_agent', kind: 'agent', label: '单项处理', position: { x: 240, y: 0 }, parentId: 'loop_items' },
            { id: 'end', kind: 'end', label: '结束', position: { x: 380, y: 0 } },
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'loop_items' },
            { id: 'e2', source: 'loop_items', target: 'item_agent', sourceHandle: 'body' },
            { id: 'e3', source: 'item_agent', target: 'loop_items' },
            { id: 'e4', source: 'loop_items', target: 'end', sourceHandle: 'next' },
          ],
        };
        const business: WorkbenchBusinessConfig = {
          nodes: {
            start: {
              kind: 'start',
              inputSchema: [
                { name: 'items', type: 'array', itemType: 'string', required: true },
              ],
            },
            loop_items: {
              kind: 'loop',
              mode: 'collection',
              collection: '${workflow.input.items}',
              maxIterations: 5,
            },
            item_agent: {
              kind: 'agent',
              agentCode: 'item-agent',
              instruction:
                '处理第 ${loop_items.output.loopIndex} 项 ${loop_items.output.loopItem}',
              inputs: {
                item: '${loop_items.output.loopItem}',
                idx: '${loop_items.output.loopIndex}',
              },
              outputSchema: [{ name: 'processed', type: 'string', required: true }],
            },
            end: {
              kind: 'end',
              outputs: [],
            },
          },
        };

        workflowId = await createAndPublishWorkflow(app, {
          name: `e2e-loop-collection-${Date.now()}`,
          canvas,
          business,
        });
        const runId = await startWorkflowRun(app, workflowId, {
          items: ['alpha', 'beta', 'gamma'],
        });
        const run = await waitForRun(app, runId, (r) =>
          TERMINAL_STATUSES.has(r.status),
        );

        expect(run.status).toBe('COMPLETED');
        expect(stubWorkbench.calls).toHaveLength(3);
        expect(stubWorkbench.calls.map((c) => c.input?.item)).toEqual([
          'alpha',
          'beta',
          'gamma',
        ]);
      } finally {
        await deleteWorkflowQuietly(app, workflowId);
      }
    },
    35_000,
  );

  it(
    '用例 5：并行执行与结果汇聚（FORK_JOIN + JOIN + SET_VARIABLE）',
    async () => {
      let workflowId: string | null = null;
      stubWorkbench.reset((req) => {
        if (req.agentId === 'finance-agent') {
          return { financeNote: 'finance-ok' };
        }
        if (req.agentId === 'legal-agent') {
          return { riskLevel: 'low' };
        }
        if (req.agentId === 'summary-agent') {
          return {
            report: `${String(req.input?.financeNote ?? '')}+${String(req.input?.riskLevel ?? '')}`,
          };
        }
        return {};
      });

      try {
        const canvas: EditorCanvasDocument = {
          nodes: [
            { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
            { id: 'fork_1', kind: 'parallel', label: '并行', position: { x: 100, y: 0 } },
            { id: 'branch_a', kind: 'agent', label: '财务', position: { x: 200, y: -60 } },
            { id: 'branch_b', kind: 'agent', label: '法务', position: { x: 200, y: 60 } },
            { id: 'join_1', kind: 'join', label: '汇聚', position: { x: 300, y: 0 } },
            { id: 'summary_agent', kind: 'agent', label: '汇总', position: { x: 420, y: 0 } },
            { id: 'end', kind: 'end', label: '结束', position: { x: 540, y: 0 } },
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'fork_1' },
            { id: 'e2', source: 'fork_1', target: 'branch_a', sourceHandle: 'a' },
            { id: 'e3', source: 'fork_1', target: 'branch_b', sourceHandle: 'b' },
            { id: 'e4', source: 'branch_a', target: 'join_1' },
            { id: 'e5', source: 'branch_b', target: 'join_1' },
            { id: 'e6', source: 'join_1', target: 'summary_agent' },
            { id: 'e7', source: 'summary_agent', target: 'end' },
          ],
        };
        const business: WorkbenchBusinessConfig = {
          nodes: {
            start: {
              kind: 'start',
              inputSchema: [{ name: 'amount', type: 'number', required: true }],
            },
            fork_1: { kind: 'parallel' },
            branch_a: {
              kind: 'agent',
              agentCode: 'finance-agent',
              instruction: '财务分析 ${workflow.input.amount}',
              outputSchema: [{ name: 'financeNote', type: 'string', required: true }],
            },
            branch_b: {
              kind: 'agent',
              agentCode: 'legal-agent',
              instruction: '法务分析 ${workflow.input.amount}',
              outputSchema: [{ name: 'riskLevel', type: 'string', required: true }],
            },
            join_1: {
              kind: 'join',
              waitFor: 'all',
              outputMappings: [
                {
                  name: 'financeNote',
                  label: '财务结论',
                  type: 'string',
                  value: '${branch_a.output.financeNote}',
                },
                {
                  name: 'riskLevel',
                  label: '风险等级',
                  type: 'string',
                  value: '${branch_b.output.riskLevel}',
                },
              ],
            },
            summary_agent: {
              kind: 'agent',
              agentCode: 'summary-agent',
              instruction:
                '汇总 ${join_1.output.financeNote} ${join_1.output.riskLevel}',
              inputs: {
                financeNote: '${join_1.output.financeNote}',
                riskLevel: '${join_1.output.riskLevel}',
              },
              outputSchema: [{ name: 'report', type: 'string', required: true }],
            },
            end: {
              kind: 'end',
              outputs: [{ name: 'report', value: '${summary_agent.output.report}' }],
            },
          },
        };

        workflowId = await createAndPublishWorkflow(app, {
          name: `e2e-fork-join-${Date.now()}`,
          canvas,
          business,
        });
        const runId = await startWorkflowRun(app, workflowId, { amount: 500 });
        const run = await waitForRun(app, runId, (r) =>
          TERMINAL_STATUSES.has(r.status),
        );

        expect(run.status).toBe('COMPLETED');
        expect(run.output).toEqual({ report: 'finance-ok+low' });
        const agentIds = stubWorkbench.calls.map((c) => c.agentId);
        expect(agentIds).toContain('finance-agent');
        expect(agentIds).toContain('legal-agent');
        expect(agentIds[agentIds.length - 1]).toBe('summary-agent');
        const summaryCall = stubWorkbench.calls.find((call) => call.agentId === 'summary-agent');
        expect(summaryCall?.upstreamHandoff?.join_1).toMatchObject({
          output: { financeNote: 'finance-ok', riskLevel: 'low' },
        });
      } finally {
        await deleteWorkflowQuietly(app, workflowId);
      }
    },
    35_000,
  );

  it(
    '用例 6：人工任务暂停恢复（HUMAN）与真实 SSE 状态流（/api/runs/:runId/stream）',
    async () => {
      let workflowId: string | null = null;
      stubWorkbench.reset((req) => ({
        result: `${String(req.input?.approved)}:${String(req.input?.comment ?? '')}`,
      }));

      try {
        const canvas: EditorCanvasDocument = {
          nodes: [
            { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
            { id: 'human_1', kind: 'human', label: '人工审批', position: { x: 120, y: 0 } },
            { id: 'after_human', kind: 'agent', label: '后续处理', position: { x: 260, y: 0 } },
            { id: 'end', kind: 'end', label: '结束', position: { x: 400, y: 0 } },
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'human_1' },
            { id: 'e2', source: 'human_1', target: 'after_human' },
            { id: 'e3', source: 'after_human', target: 'end' },
          ],
        };
        const business: WorkbenchBusinessConfig = {
          nodes: {
            start: {
              kind: 'start',
              inputSchema: [{ name: 'topic', type: 'string', required: true }],
            },
            human_1: {
              kind: 'human',
              title: '人工审批',
              description: '请审批 ${workflow.input.topic}',
              assigneeRoles: ['reviewer'],
              outputSchema: [
                { name: 'approved', type: 'boolean', required: true },
                { name: 'comment', type: 'string', required: true },
              ],
            },
            after_human: {
              kind: 'agent',
              agentCode: 'after-human-agent',
              instruction: '执行审批后动作 ${human_1.output.comment}',
              inputs: {
                approved: '${human_1.output.approved}',
                comment: '${human_1.output.comment}',
              },
              outputSchema: [{ name: 'result', type: 'string', required: true }],
            },
            end: {
              kind: 'end',
              outputs: [
                { name: 'result', value: '${after_human.output.result}' },
              ],
            },
          },
        };

        workflowId = await createAndPublishWorkflow(app, {
          name: `e2e-human-sse-${Date.now()}`,
          canvas,
          business,
        });
        const runId = await startWorkflowRun(app, workflowId, {
          topic: 'release-check',
        });

        const pausedRun = await waitForRun(app, runId, (r) =>
          r.tasks.some(
            (t) =>
              t.taskType === 'HUMAN' &&
              (t.status === 'IN_PROGRESS' || t.status === 'SCHEDULED'),
          ),
        );
        const humanTask = pausedRun.tasks.find((t) => t.taskType === 'HUMAN')!;

        // 订阅真实 SSE 流，并在连接建立后提交人工任务完成
        const ssePromise = fetch(`${baseUrl}/api/runs/${runId}/stream`).then(
          async (res) => {
            expect(res.status).toBe(200);
            expect(res.headers.get('content-type')).toContain('text/event-stream');
            return res.text();
          },
        );

        await sleep(300);
        await request(app.getHttpServer())
          .post(`/api/runs/${runId}/human-tasks/${humanTask.taskId}/complete`)
          .send({ output: { approved: true, comment: 'lgtm-from-human' } })
          .expect(201);

        const completedRun = await waitForRun(app, runId, (r) =>
          TERMINAL_STATUSES.has(r.status),
        );
        expect(completedRun.status).toBe('COMPLETED');
        expect(completedRun.output).toEqual({
          result: 'true:lgtm-from-human',
        });

        const sseBody = await ssePromise;
        expect(sseBody).toContain('event: run');
        expect(sseBody).toContain('event: done');
        expect(sseBody).toContain('"status":"COMPLETED"');
      } finally {
        await deleteWorkflowQuietly(app, workflowId);
      }
    },
    35_000,
  );

  it(
    '用例 7：Agent 会话复用持久化与跨 Agent 隔离（PostgreSQL workflow_run_sessions）',
    async () => {
      let workflowId: string | null = null;
      stubWorkbench.reset((req, callIdx) => {
        if (req.agentId === 'pricing-calc') {
          return {
            finalAmount: callIdx === 0 ? 100 : 120,
            planSummary: callIdx === 0 ? 'draft-1' : 'draft-2',
          };
        }
        if (req.agentId === 'compliance-reviewer') {
          return {
            approved: callIdx > 0,
            feedback: callIdx === 0 ? 'retry' : 'ok',
          };
        }
        return {};
      });

      try {
        const canvas: EditorCanvasDocument = {
          nodes: [
            { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
            { id: 'loop_sess', kind: 'loop', label: '会话循环', position: { x: 100, y: 0 } },
            { id: 'calc_agent', kind: 'agent', label: '计算', position: { x: 180, y: 0 }, parentId: 'loop_sess' },
            { id: 'review_agent', kind: 'agent', label: '审核', position: { x: 260, y: 0 }, parentId: 'loop_sess' },
            { id: 'end', kind: 'end', label: '结束', position: { x: 380, y: 0 } },
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'loop_sess' },
            { id: 'e2', source: 'loop_sess', target: 'calc_agent', sourceHandle: 'body' },
            { id: 'e3', source: 'calc_agent', target: 'review_agent' },
            { id: 'e4', source: 'review_agent', target: 'loop_sess' },
            { id: 'e5', source: 'loop_sess', target: 'end', sourceHandle: 'next' },
          ],
        };
        const business: WorkbenchBusinessConfig = {
          nodes: {
            start: {
              kind: 'start',
              inputSchema: [{ name: 'basePrice', type: 'number', required: true }],
            },
            loop_sess: {
              kind: 'loop',
              mode: 'condition',
              maxIterations: 3,
              onMaxIterationsExceeded: 'fail',
              exitCondition: {
                combinator: 'all',
                conditions: [
                  {
                    left: { kind: 'nodeOutput', nodeId: 'review_agent', path: ['approved'] },
                    operator: 'eq',
                    right: { kind: 'literal', value: true },
                  },
                ],
              },
              outputMappings: [
                {
                  name: 'finalAmount',
                  label: '最终金额',
                  type: 'number',
                  value: '${calc_agent.output.finalAmount}',
                },
              ],
            },
            calc_agent: {
              kind: 'agent',
              agentCode: 'pricing-calc',
              session: 'run',
              instruction: '计算 ${workflow.input.basePrice}',
              outputSchema: [
                { name: 'finalAmount', type: 'number', required: true },
                { name: 'planSummary', type: 'string', required: true },
              ],
            },
            review_agent: {
              kind: 'agent',
              agentCode: 'compliance-reviewer',
              session: 'run',
              instruction: '审核 ${calc_agent.output.finalAmount}',
              outputSchema: [
                { name: 'approved', type: 'boolean', required: true },
                { name: 'feedback', type: 'string', required: true },
              ],
            },
            end: {
              kind: 'end',
              outputs: [
                { name: 'finalAmount', value: '${loop_sess.output.finalAmount}' },
              ],
            },
          },
        };

        workflowId = await createAndPublishWorkflow(app, {
          name: `e2e-session-isolation-${Date.now()}`,
          canvas,
          business,
        });
        const runRes = await request(app.getHttpServer())
          .post(`/api/workflows/${workflowId}/runs`)
          .send({ input: { basePrice: 90 } })
          .expect(201);
        const { runId, conductorWorkflowId } = runRes.body as {
          runId: string;
          conductorWorkflowId: string;
        };

        const run = await waitForRun(app, runId, (r) =>
          TERMINAL_STATUSES.has(r.status),
        );
        expect(run.status).toBe('COMPLETED');

        const calcCalls = stubWorkbench.calls.filter(
          (c) => c.agentId === 'pricing-calc',
        );
        const reviewCalls = stubWorkbench.calls.filter(
          (c) => c.agentId === 'compliance-reviewer',
        );
        expect(calcCalls).toHaveLength(2);
        expect(reviewCalls).toHaveLength(2);

        expect(calcCalls[0].sessionId).toBeUndefined();
        expect(calcCalls[1].sessionId).toBe('stub-session-pricing-calc');
        expect(reviewCalls[0].sessionId).toBeUndefined();
        expect(reviewCalls[1].sessionId).toBe('stub-session-compliance-reviewer');

        const db = app.get<Database>(DATABASE);
        const persisted = await db
          .select()
          .from(workflowRunSessions)
          .where(eq(workflowRunSessions.conductorWorkflowId, conductorWorkflowId));
        expect(persisted).toHaveLength(2);
        expect(
          Object.fromEntries(persisted.map((r) => [r.agentCode, r.sessionId])),
        ).toEqual({
          'pricing-calc': 'stub-session-pricing-calc',
          'compliance-reviewer': 'stub-session-compliance-reviewer',
        });
      } finally {
        await deleteWorkflowQuietly(app, workflowId);
      }
    },
    35_000,
  );

  it(
    '用例 8：外部平台异常可重试自动恢复（network_error -> 重试成功）与不可重试立即终止（403 -> 仅调用 1 次）',
    async () => {
      let workflowId: string | null = null;
      try {
        const canvas: EditorCanvasDocument = {
          nodes: [
            { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
            { id: 'agent_1', kind: 'agent', label: '平台调用', position: { x: 140, y: 0 } },
            { id: 'end', kind: 'end', label: '结束', position: { x: 280, y: 0 } },
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'agent_1' },
            { id: 'e2', source: 'agent_1', target: 'end' },
          ],
        };
        const business: WorkbenchBusinessConfig = {
          nodes: {
            start: {
              kind: 'start',
              inputSchema: [{ name: 'topic', type: 'string', required: true }],
            },
            agent_1: {
              kind: 'agent',
              agentCode: 'pricing-calc',
              instruction: '处理 ${workflow.input.topic}',
              outputSchema: [{ name: 'ok', type: 'boolean', required: true }],
            },
            end: {
              kind: 'end',
              outputs: [{ name: 'ok', value: '${agent_1.output.ok}' }],
            },
          },
        };

        workflowId = await createAndPublishWorkflow(app, {
          name: `e2e-retry-policy-${Date.now()}`,
          canvas,
          business,
        });

        // 8a：可重试异常（network_error）第 1 次失败，Conductor 原生自动重试第 2 次成功，且幂等键一致
        stubWorkbench.reset((_req, callIdx) => {
          if (callIdx === 0) {
            throw new WorkbenchError('network_error', 'connect ECONNREFUSED');
          }
          return { ok: true };
        });
        const retryRunId = await startWorkflowRun(app, workflowId, {
          topic: 'retry-ok',
        });
        const retryRun = await waitForRun(app, retryRunId, (r) =>
          TERMINAL_STATUSES.has(r.status),
        );
        expect(retryRun.status).toBe('COMPLETED');
        expect(retryRun.output).toEqual({ ok: true });
        expect(stubWorkbench.calls).toHaveLength(2);
        expect(stubWorkbench.calls[0].idempotencyKey).toBe(
          stubWorkbench.calls[1].idempotencyKey,
        );

        // 8b：不可重试异常（insufficient_scope 403）直接 FAILED_WITH_TERMINAL_ERROR，仅调用 1 次
        stubWorkbench.reset(() => {
          throw new WorkbenchError('insufficient_scope', 'missing scope', 403);
        });
        const termRunId = await startWorkflowRun(app, workflowId, {
          topic: 'terminal-403',
        });
        const termRun = await waitForRun(app, termRunId, (r) =>
          TERMINAL_STATUSES.has(r.status),
        );
        expect(termRun.status).toBe('FAILED');
        expect(stubWorkbench.calls).toHaveLength(1);
        expect(termRun.reasonForIncompletion).toContain('APP_UNAUTHORIZED');
      } finally {
        await deleteWorkflowQuietly(app, workflowId);
      }
    },
    35_000,
  );

  it(
    '用例 9：自动接收上游成果与指定输入在真实 Conductor 中正交传递',
    async () => {
      let workflowId: string | null = null;
      try {
        const canvas: EditorCanvasDocument = {
          nodes: [
            { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
            { id: 'agent_a', kind: 'agent', label: '计算节点', position: { x: 140, y: 0 } },
            { id: 'agent_b', kind: 'agent', label: '审核节点', position: { x: 280, y: 0 } },
            { id: 'agent_c', kind: 'agent', label: '独立节点', position: { x: 420, y: 0 } },
            { id: 'end', kind: 'end', label: '结束', position: { x: 560, y: 0 } },
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'agent_a' },
            { id: 'e2', source: 'agent_a', target: 'agent_b' },
            { id: 'e3', source: 'agent_b', target: 'agent_c' },
            { id: 'e4', source: 'agent_c', target: 'end' },
          ],
        };
        const business: WorkbenchBusinessConfig = {
          nodes: {
            start: {
              kind: 'start',
              inputSchema: [{ name: 'standard', type: 'string', required: true }],
            },
            agent_a: {
              kind: 'agent',
              agentCode: 'pricing-calc',
              instruction: '生成计算报告',
              outputSchema: [{ name: 'report', type: 'string', required: true }],
            },
            agent_b: {
              kind: 'agent',
              agentCode: 'compliance-reviewer',
              instruction: '审核上游报告与标准',
              inputs: { standard: '${workflow.input.standard}' },
              outputSchema: [{ name: 'verdict', type: 'string', required: true }],
            },
            agent_c: {
              kind: 'agent',
              agentCode: 'approval-notifier',
              instruction: '独立发送通知',
              inheritUpstream: false,
              inputs: { standard: '${workflow.input.standard}' },
              outputSchema: [{ name: 'sent', type: 'boolean', required: true }],
            },
            end: {
              kind: 'end',
              outputs: [{ name: 'verdict', value: '${agent_b.output.verdict}' }],
            },
          },
        };

        workflowId = await createAndPublishWorkflow(app, {
          name: `e2e-upstream-handoff-${Date.now()}`,
          canvas,
          business,
        });
        stubWorkbench.reset((req) => {
          if (req.agentId === 'pricing-calc') {
            return { report: 'total=998' };
          }
          if (req.agentId === 'compliance-reviewer') {
            return { verdict: 'pass' };
          }
          return { sent: true };
        });

        const runId = await startWorkflowRun(app, workflowId, {
          standard: 'GB-2026',
        });
        const completed = await waitForRun(app, runId, (r) =>
          TERMINAL_STATUSES.has(r.status),
        );
        expect(completed.status).toBe('COMPLETED');
        expect(completed.output).toEqual({ verdict: 'pass' });

        expect(stubWorkbench.calls).toHaveLength(3);
        const [callA, callB, callC] = stubWorkbench.calls;
        expect(callA.upstreamHandoff).toBeUndefined();
        expect(callB.upstreamHandoff).toEqual({
          agent_a: {
            nodeId: 'agent_a',
            label: '计算节点',
            kind: 'agent',
            output: { report: 'total=998' },
          },
        });
        expect(callB.input).toEqual({ standard: 'GB-2026' });
        expect(callC.upstreamHandoff).toBeUndefined();
        expect(callC.input).toEqual({ standard: 'GB-2026' });
      } finally {
        await deleteWorkflowQuietly(app, workflowId);
      }
    },
    35_000,
  );

  it('多智能体调度只传一份目标和历史，保留步骤顺序', async () => {
    let workflowId: string | null = null;
    const goal = '汇总季度回款差额';
    const note = '唯一的首轮分析结果';
    stubWorkbench.reset((req) => req.agentId === 'finance-agent' ? { note } : { report: '已复核' });
    try {
      workflowId = await createAndPublishWorkflow(app, {
        name: `e2e-supervisor-context-${Date.now()}`,
        canvas: {
          nodes: [
            { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
            { id: 'review', kind: 'supervisor', label: '复核', position: { x: 200, y: 0 } },
            { id: 'end', kind: 'end', label: '结束', position: { x: 400, y: 0 } },
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'review' },
            { id: 'e2', source: 'review', target: 'end' },
          ],
        },
        business: { nodes: {
          start: { kind: 'start', inputSchema: [] },
          review: {
            kind: 'supervisor', goal, allowedAgents: ['finance-agent', 'summary-agent'], maxSteps: 2,
            outputSchema: [{ name: 'report', type: 'string', required: true }],
          },
          end: { kind: 'end', outputs: [{ name: 'report', value: '${review.output.report}' }] },
        } },
      });
      const runId = await startWorkflowRun(app, workflowId, {});
      const run = await waitForRun(app, runId, (r) => TERMINAL_STATUSES.has(r.status));
      expect(run.output).toEqual({ report: '已复核' });
      expect(stubWorkbench.calls).toHaveLength(2);
      const second = stubWorkbench.calls[1];
      expect(second.input).toMatchObject({ goal, previousResults: [{ note }] });
      expect(second.instruction).not.toContain(goal);
      expect(second.instruction).not.toContain(note);
      expect(second.instruction).toContain('finance-agent');
    } finally {
      await deleteWorkflowQuietly(app, workflowId);
    }
  }, 35_000);
});
