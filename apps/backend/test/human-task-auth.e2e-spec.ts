import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types.js';
import type {
  EditorCanvasDocument,
  WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import {
  WORKBENCH_PORT,
  type AgentExecutionHandle,
  type AgentExecutionResult,
  type AgentSummary,
  type WorkbenchPort,
} from '../src/integrations/workbench/workbench.port.js';

const SIGNING_SECRET = 'test-e2e-gateway-secret';

class NoopWorkbenchPort implements WorkbenchPort {
  async listAgents(): Promise<AgentSummary[]> {
    return [];
  }
  async getAgent(): Promise<AgentSummary | null> {
    return null;
  }
  async executeAgent(): Promise<AgentExecutionHandle> {
    return { executionId: 'noop' };
  }
  async getExecution(executionId: string): Promise<AgentExecutionResult> {
    return { executionId, status: 'succeeded', output: {} };
  }
  async cancelExecution(): Promise<void> {}
}

function buildGatewayHeaders(params: {
  userId: string;
  username: string;
  roles: string[];
  tenantId?: string;
  secret?: string;
}): Record<string, string> {
  const timestamp = String(Date.now());
  const rolesHeader = params.roles.join(',');
  const tenantId = params.tenantId ?? 'tenant-1';
  const canonical = `${params.userId}\n${params.username}\n${rolesHeader}\n${tenantId}\n${timestamp}`;
  const signature = createHmac('sha256', params.secret ?? SIGNING_SECRET)
    .update(canonical)
    .digest('hex');
  return {
    'x-workbench-user-id': params.userId,
    'x-workbench-username': params.username,
    'x-workbench-roles': rolesHeader,
    'x-workbench-tenant-id': tenantId,
    'x-workbench-timestamp': timestamp,
    'x-workbench-signature': signature,
  };
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe('人工任务身份鉴权与角色权限校验 (e2e)', () => {
  let app: INestApplication<App>;
  let prevAuthEnabled: string | undefined;
  let prevDevBypass: string | undefined;
  let prevSecret: string | undefined;

  beforeAll(async () => {
    prevAuthEnabled = process.env.WORKBENCH_GATEWAY_AUTH_ENABLED;
    prevDevBypass = process.env.WORKBENCH_DEV_AUTH_BYPASS;
    prevSecret = process.env.WORKBENCH_GATEWAY_SIGNING_SECRET;
    delete process.env.WORKBENCH_GATEWAY_AUTH_ENABLED;
    delete process.env.WORKBENCH_DEV_AUTH_BYPASS;
    process.env.WORKBENCH_GATEWAY_SIGNING_SECRET = SIGNING_SECRET;

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(WORKBENCH_PORT)
      .useValue(new NoopWorkbenchPort())
      .compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
  }, 30_000);

  afterAll(async () => {
    if (prevAuthEnabled === undefined) {
      delete process.env.WORKBENCH_GATEWAY_AUTH_ENABLED;
    } else {
      process.env.WORKBENCH_GATEWAY_AUTH_ENABLED = prevAuthEnabled;
    }
    if (prevDevBypass === undefined) {
      delete process.env.WORKBENCH_DEV_AUTH_BYPASS;
    } else {
      process.env.WORKBENCH_DEV_AUTH_BYPASS = prevDevBypass;
    }
    if (prevSecret === undefined) {
      delete process.env.WORKBENCH_GATEWAY_SIGNING_SECRET;
    } else {
      process.env.WORKBENCH_GATEWAY_SIGNING_SECRET = prevSecret;
    }
    if (app) {
      await app.close();
    }
  }, 15_000);

  it(
    '开启网关鉴权后：无身份或伪造签名返回 401，非授权角色返回 403，授权角色成功提交并写入审计',
    async () => {
      let workflowId: string | null = null;
      try {
        const canvas: EditorCanvasDocument = {
          nodes: [
            { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
            { id: 'human_1', kind: 'human', label: '人工审批', position: { x: 140, y: 0 } },
            { id: 'end', kind: 'end', label: '结束', position: { x: 280, y: 0 } },
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'human_1' },
            { id: 'e2', source: 'human_1', target: 'end' },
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
              description: '审批 ${workflow.input.topic}',
              assigneeRoles: ['reviewer'],
              outputSchema: [
                { name: 'approved', type: 'boolean', required: true },
              ],
            },
            end: {
              kind: 'end',
              outputs: [
                { name: 'approved', value: '${human_1.output.approved}' },
              ],
            },
          },
        };

        const reviewerHeaders = buildGatewayHeaders({
          userId: 'u-reviewer-1',
          username: 'alice.reviewer',
          roles: ['reviewer'],
        });

        const createRes = await request(app.getHttpServer())
          .post('/api/workflows')
          .set(reviewerHeaders)
          .send({ name: `e2e-human-auth-${Date.now()}`, canvas, business })
          .expect(201);
        workflowId = (createRes.body as { id: string }).id;

        await request(app.getHttpServer())
          .post(`/api/workflows/${workflowId}/publish`)
          .set(reviewerHeaders)
          .expect(201);

        const runRes = await request(app.getHttpServer())
          .post(`/api/workflows/${workflowId}/runs`)
          .set(reviewerHeaders)
          .send({ input: { topic: 'auth-check' } })
          .expect(201);
        const runId = (runRes.body as { runId: string }).runId;

        let humanTaskId: string | null = null;
        for (let i = 0; i < 40; i += 1) {
          const detail = await request(app.getHttpServer())
            .get(`/api/runs/${runId}`)
            .set(reviewerHeaders)
            .expect(200);
          const tasks = (
            detail.body as {
              tasks: Array<{ taskId: string; taskType: string; status: string }>;
            }
          ).tasks;
          const active = tasks.find(
            (t) =>
              t.taskType === 'HUMAN' &&
              (t.status === 'IN_PROGRESS' || t.status === 'SCHEDULED'),
          );
          if (active) {
            humanTaskId = active.taskId;
            break;
          }
          await sleep(200);
        }
        expect(humanTaskId).toBeTruthy();

        // 1. 无身份头调用 GET /api/human-tasks 与 POST complete -> 401
        const unauthList = await request(app.getHttpServer())
          .get('/api/human-tasks')
          .expect(401);
        expect((unauthList.body as { code?: string }).code).toBe(
          'WORKBENCH_AUTH_REQUIRED',
        );

        const unauthComplete = await request(app.getHttpServer())
          .post(`/api/runs/${runId}/human-tasks/${humanTaskId}/complete`)
          .send({ output: { approved: true } })
          .expect(401);
        expect((unauthComplete.body as { code?: string }).code).toBe(
          'WORKBENCH_AUTH_REQUIRED',
        );

        // 2. 伪造签名头 -> 401
        const forgedHeaders = buildGatewayHeaders({
          userId: 'u-forged',
          username: 'forged',
          roles: ['reviewer'],
          secret: 'wrong-secret',
        });
        await request(app.getHttpServer())
          .post(`/api/runs/${runId}/human-tasks/${humanTaskId}/complete`)
          .set(forgedHeaders)
          .send({ output: { approved: true } })
          .expect(401);

        // 3. 合法 HMAC 签名但角色不在 assigneeRoles (['viewer']) -> 403
        const viewerHeaders = buildGatewayHeaders({
          userId: 'u-viewer',
          username: 'viewer-user',
          roles: ['viewer'],
        });
        const forbiddenRes = await request(app.getHttpServer())
          .post(`/api/runs/${runId}/human-tasks/${humanTaskId}/complete`)
          .set(viewerHeaders)
          .send({ output: { approved: true } })
          .expect(403);
        expect((forbiddenRes.body as { code?: string }).code).toBe(
          'HUMAN_TASK_UNAUTHORIZED',
        );

        // 4. 合法 HMAC 签名且具备授权角色 ['reviewer'] -> 200/201，跨用户场景下（所有者 user-a 与审核人 user-b）
        // 审核人列表中可见、无关用户 user-c 不可见且禁止提交
        const ownerHeaders = buildGatewayHeaders({
          userId: 'u-owner-1',
          username: 'owner.alice',
          roles: ['member'],
        });
        const assigneeHeaders = buildGatewayHeaders({
          userId: 'u-reviewer-b',
          username: 'bob.reviewer',
          roles: ['reviewer'],
        });
        const strangerHeaders = buildGatewayHeaders({
          userId: 'u-stranger-c',
          username: 'charlie.stranger',
          roles: ['member'],
        });

        // 先验证跨用户列表可见性：所有者自己创建并指派给 reviewer，bob.reviewer 可在待办中看到
        const crossCreate = await request(app.getHttpServer())
          .post('/api/workflows')
          .set(ownerHeaders)
          .send({ name: `cross-human-${Date.now()}`, canvas, business })
          .expect(201);
        const crossWfId = (crossCreate.body as { id: string }).id;
        try {
          await request(app.getHttpServer())
            .post(`/api/workflows/${crossWfId}/publish`)
            .set(ownerHeaders)
            .expect(201);
          const crossRunRes = await request(app.getHttpServer())
            .post(`/api/workflows/${crossWfId}/runs`)
            .set(ownerHeaders)
            .send({ input: { topic: 'cross-user-check' } })
            .expect(201);
          const crossRunId = (crossRunRes.body as { runId: string }).runId;

          let crossHumanTaskId: string | null = null;
          const crossDeadline = Date.now() + 15_000;
          while (Date.now() < crossDeadline) {
            const r = await request(app.getHttpServer())
              .get(`/api/runs/${crossRunId}`)
              .set(ownerHeaders)
              .expect(200);
            const active = (r.body as { tasks: Array<{ taskId: string; taskType: string; status: string }> }).tasks.find(
              (t) => t.taskType === 'HUMAN' && (t.status === 'IN_PROGRESS' || t.status === 'SCHEDULED'),
            );
            if (active) {
              crossHumanTaskId = active.taskId;
              break;
            }
            await sleep(200);
          }
          expect(crossHumanTaskId).toBeTruthy();

          const listForAssignee = await request(app.getHttpServer())
            .get('/api/human-tasks')
            .set(assigneeHeaders)
            .expect(200);
          expect(
            (listForAssignee.body as Array<{ taskId: string }>).some(
              (item) => item.taskId === crossHumanTaskId,
            ),
          ).toBe(true);

          const listForStranger = await request(app.getHttpServer())
            .get('/api/human-tasks')
            .set(strangerHeaders)
            .expect(200);
          expect(
            (listForStranger.body as Array<{ taskId: string }>).some(
              (item) => item.taskId === crossHumanTaskId,
            ),
          ).toBe(false);

          await request(app.getHttpServer())
            .post(`/api/runs/${crossRunId}/human-tasks/${crossHumanTaskId}/complete`)
            .set(strangerHeaders)
            .send({ output: { approved: true } })
            .expect(403);

          await request(app.getHttpServer())
            .post(`/api/runs/${crossRunId}/human-tasks/${crossHumanTaskId}/complete`)
            .set(assigneeHeaders)
            .send({ output: { approved: true } })
            .expect(201);
        } finally {
          await request(app.getHttpServer())
            .delete(`/api/workflows/${crossWfId}`)
            .set(ownerHeaders);
        }

        await request(app.getHttpServer())
          .get('/api/human-tasks')
          .set(reviewerHeaders)
          .expect(200);

        const okRes = await request(app.getHttpServer())
          .post(`/api/runs/${runId}/human-tasks/${humanTaskId}/complete`)
          .set(reviewerHeaders)
          .send({ output: { approved: true } })
          .expect(201);

        const tasks = (
          okRes.body as {
            tasks: Array<{
              taskId: string;
              outputData?: Record<string, unknown> | null;
            }>;
          }
        ).tasks;
        const completedHuman = tasks.find((t) => t.taskId === humanTaskId);
        expect(completedHuman?.outputData?._audit).toMatchObject({
          completedBy: 'u-reviewer-1',
          authSource: 'gateway_hmac',
        });
      } finally {
        if (workflowId) {
          const cleanupHeaders = buildGatewayHeaders({
            userId: 'u-reviewer-1',
            username: 'alice.reviewer',
            roles: ['reviewer'],
          });
          await request(app.getHttpServer())
            .delete(`/api/workflows/${workflowId}`)
            .set(cleanupHeaders);
        }
      }
    },
    35_000,
  );
});
