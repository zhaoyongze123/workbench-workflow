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

const SIGNING_SECRET = 'test-e2e-isolation-secret';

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
  roles?: string[];
}): Record<string, string> {
  const timestamp = String(Date.now());
  const rolesHeader = (params.roles ?? ['member']).join(',');
  const tenantId = 'default';
  const canonical = `${params.userId}\n${params.username}\n${rolesHeader}\n${tenantId}\n${timestamp}`;
  const signature = createHmac('sha256', SIGNING_SECRET)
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

function minimalDraft(): {
  canvas: EditorCanvasDocument;
  business: WorkbenchBusinessConfig;
} {
  return {
    canvas: {
      nodes: [
        { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
        { id: 'agent_1', kind: 'agent', label: '处理', position: { x: 140, y: 0 } },
        { id: 'end', kind: 'end', label: '结束', position: { x: 280, y: 0 } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'agent_1' },
        { id: 'e2', source: 'agent_1', target: 'end' },
      ],
    },
    business: {
      nodes: {
        start: {
          kind: 'start',
          inputSchema: [{ name: 'topic', type: 'string', required: true }],
        },
        agent_1: {
          kind: 'agent',
          agentCode: 'demo-agent',
          instruction: '处理 ${workflow.input.topic}',
          outputSchema: [{ name: 'summary', type: 'string', required: true }],
        },
        end: {
          kind: 'end',
          outputs: [{ name: 'summary', value: '${agent_1.output.summary}' }],
        },
      },
    },
  };
}

describe('全接口鉴权与用户间隔离 (e2e)', () => {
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
    '未登录返回 401；用户 A 的工作流对用户 B 不可见且禁止读写删发布',
    async () => {
      const userA = buildGatewayHeaders({ userId: 'sso-user-a', username: 'alice' });
      const userB = buildGatewayHeaders({ userId: 'sso-user-b', username: 'bob' });
      let workflowId: string | null = null;

      try {
        // 1. 未登录访问受保护接口返回 401
        await request(app.getHttpServer()).get('/api/workflows').expect(401);
        await request(app.getHttpServer()).get('/api/dashboard').expect(401);
        await request(app.getHttpServer()).get('/api/triggers').expect(401);

        // 2. 用户 A 创建工作流
        const draft = minimalDraft();
        const createRes = await request(app.getHttpServer())
          .post('/api/workflows')
          .set(userA)
          .send({ name: `isolation-${Date.now()}`, ...draft })
          .expect(201);
        workflowId = (createRes.body as { id: string }).id;

        const listARes = await request(app.getHttpServer())
          .get('/api/workflows')
          .set(userA)
          .expect(200);
        expect(
          (listARes.body as Array<{ id: string }>).some((w) => w.id === workflowId),
        ).toBe(true);

        // 3. 用户 B 列表不可见，直接读写删发布均返回 403
        const listBRes = await request(app.getHttpServer())
          .get('/api/workflows')
          .set(userB)
          .expect(200);
        expect(
          (listBRes.body as Array<{ id: string }>).some((w) => w.id === workflowId),
        ).toBe(false);

        const forbiddenGet = await request(app.getHttpServer())
          .get(`/api/workflows/${workflowId}`)
          .set(userB)
          .expect(403);
        expect((forbiddenGet.body as { code?: string }).code).toBe(
          'WORKFLOW_FORBIDDEN',
        );

        await request(app.getHttpServer())
          .put(`/api/workflows/${workflowId}`)
          .set(userB)
          .send({ name: 'hijacked', ...draft })
          .expect(403);

        await request(app.getHttpServer())
          .post(`/api/workflows/${workflowId}/publish`)
          .set(userB)
          .expect(403);

        await request(app.getHttpServer())
          .delete(`/api/workflows/${workflowId}`)
          .set(userB)
          .expect(403);

        // 4. 用户 A 自身发布正常
        await request(app.getHttpServer())
          .post(`/api/workflows/${workflowId}/publish`)
          .set(userA)
          .expect(201);

        // 5. 未配置网关时 Open API 严格拒绝未认证请求
        await request(app.getHttpServer())
          .get('/api/open/capabilities/non-existent')
          .expect(401);
        await request(app.getHttpServer())
          .put('/api/integration/users/sso-user-sync-test')
          .send({ active: true, version: '1' })
          .expect(401);
      } finally {
        if (workflowId) {
          await request(app.getHttpServer())
            .delete(`/api/workflows/${workflowId}`)
            .set(userA);
        }
      }
    },
    30_000,
  );

  it('官方用户同步按 version 幂等更新，成员停用后拒绝业务请求', async () => {
    const { WorkbenchSdkBridge } = await import(
      '../src/integrations/workbench/workbench-sdk.bridge.js'
    );
    const bridge = app.get(WorkbenchSdkBridge);
    const userId = `sync-user-${Date.now()}`;

    const r1 = await bridge.applyUserSync(userId, {
      active: true,
      version: '2',
      profile: { displayName: 'Sync V2', email: 'v2@example.com' },
    });
    expect(r1).toEqual({ applied: true, version: 2, active: true });

    // 旧版本 (1 < 2) 不应覆盖
    const rStale = await bridge.applyUserSync(userId, {
      active: false,
      version: '1',
      profile: { displayName: 'Stale V1' },
    });
    expect(rStale).toEqual({ applied: false, version: 2, active: true });

    // 新版本 (3 > 2) 将用户置为停用
    const r3 = await bridge.applyUserSync(userId, {
      active: false,
      version: '3',
    });
    expect(r3).toEqual({ applied: true, version: 3, active: false });

    const disabledHeaders = buildGatewayHeaders({ userId, username: userId });
    const denied = await request(app.getHttpServer())
      .get('/api/workflows')
      .set(disabledHeaders)
      .expect(401);
    expect((denied.body as { code?: string }).code).toBe(
      'WORKBENCH_USER_DISABLED',
    );
  });
});
