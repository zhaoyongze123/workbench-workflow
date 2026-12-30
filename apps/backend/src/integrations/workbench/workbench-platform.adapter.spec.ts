import { describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import {
  WorkbenchPlatformAdapter,
  normalizeIdempotencyKey,
} from './workbench-platform.adapter.js';
import type { WorkbenchSdkBridge } from './workbench-sdk.bridge.js';
import { PlatformIntegrationError } from './platform-error.js';

function createConfigMock(): ConfigService {
  return {
    get: (key: string) => (key === 'WORKBENCH_TIMEOUT_MS' ? '5000' : undefined),
  } as unknown as ConfigService;
}

function createDbStub(existingRow: Record<string, unknown> | null = null) {
  const updates: unknown[] = [];
  const db = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => (existingRow ? [existingRow] : []),
        }),
      }),
    }),
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: async () => undefined,
      }),
    }),
    update: () => ({
      set: (val: unknown) => {
        updates.push(val);
        return {
          where: async () => undefined,
        };
      },
    }),
    delete: () => ({
      where: async () => undefined,
    }),
  };
  return { db, updates };
}

describe('WorkbenchPlatformAdapter', () => {
  it('normalizeIdempotencyKey 清洗非法字符并在超长时确定性截断', () => {
    expect(normalizeIdempotencyKey('wf-1:agent_1:0')).toBe('wf-1:agent_1:0');
    expect(normalizeIdempotencyKey('wf 1/agent@2')).toBe('wf_1_agent_2');
    const long = 'a'.repeat(160);
    const normalized = normalizeIdempotencyKey(long);
    expect(normalized.length).toBeLessThanOrEqual(128);
    expect(/^[A-Za-z0-9._:-]{1,128}$/.test(normalized)).toBe(true);
    expect(normalizeIdempotencyKey(long)).toBe(normalized);
  });

  it('listAgents 通过官方 platform(caller) 分页拉取并映射 AgentSummary', async () => {
    const listAgentsMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 0,
            data: {
              items: [{ agentCode: 'a1', name: '助手一', description: 'desc1' }],
              nextCursor: 'c2',
              hasMore: true,
            },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 0,
            data: {
              items: [{ agentCode: 'a2', name: '助手二' }],
              nextCursor: null,
              hasMore: false,
            },
          }),
          { status: 200 },
        ),
      );

    const bridge = {
      resolveAgentPlatform: vi.fn().mockResolvedValue({ listAgents: listAgentsMock }),
    } as unknown as WorkbenchSdkBridge;

    const { db } = createDbStub();
    const adapter = new WorkbenchPlatformAdapter(
      createConfigMock(),
      bridge,
      db as never,
    );

    const agents = await adapter.listAgents();
    expect(agents).toHaveLength(2);
    expect(agents[0]).toMatchObject({ id: 'a1', name: '助手一', description: 'desc1' });
    expect(agents[1]).toMatchObject({ id: 'a2', name: '助手二' });
  });

  it('executeAgent 在已有 running 远端记录时直接恢复而不重复提交', async () => {
    const invokeAgentMock = vi.fn();
    const bridge = {
      resolveAgentPlatform: vi.fn().mockResolvedValue({ invokeAgent: invokeAgentMock }),
    } as unknown as WorkbenchSdkBridge;

    const { db } = createDbStub({
      idempotencyKey: 'wf-1:node_a:0',
      remoteRunId: '9001',
      conversationId: '8001',
      status: 'running',
    });
    const adapter = new WorkbenchPlatformAdapter(
      createConfigMock(),
      bridge,
      db as never,
    );

    const handle = await adapter.executeAgent({
      agentId: 'calc-agent',
      instruction: 'hi',
      idempotencyKey: 'wf-1:node_a:0',
    });
    expect(handle).toEqual({ executionId: '9001', sessionId: '8001' });
    expect(invokeAgentMock).not.toHaveBeenCalled();
  });

  it('getExecution 正确映射 completed 与 JSON 输出', async () => {
    const getAgentRunMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: 0,
          data: {
            conversationId: '8001',
            runId: '9001',
            status: 'completed',
            answer: '{"ok":true,"total":42}',
          },
        }),
        { status: 200 },
      ),
    );
    const bridge = {
      resolveAgentPlatform: vi.fn().mockResolvedValue({ getAgentRun: getAgentRunMock }),
    } as unknown as WorkbenchSdkBridge;

    const { db } = createDbStub({
      idempotencyKey: 'k1',
      remoteRunId: '9001',
    });
    const adapter = new WorkbenchPlatformAdapter(
      createConfigMock(),
      bridge,
      db as never,
    );

    const res = await adapter.getExecution('9001');
    expect(res.status).toBe('succeeded');
    expect(res.output).toEqual({ ok: true, total: 42 });
  });

  it('cancelExecution 将 409 视为已终态幂等成功', async () => {
    const cancelAgentRunMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 409 }));
    const bridge = {
      resolveAgentPlatform: vi.fn().mockResolvedValue({ cancelAgentRun: cancelAgentRunMock }),
    } as unknown as WorkbenchSdkBridge;
    const { db, updates } = createDbStub();
    const adapter = new WorkbenchPlatformAdapter(
      createConfigMock(),
      bridge,
      db as never,
    );

    await expect(adapter.cancelExecution('9001', '用户取消')).resolves.toBeUndefined();
    expect(updates.length).toBe(1);
  });

  it('listExecutionOutputs 对 403 抛出 APP_UNAUTHORIZED', async () => {
    const listOutputsMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 403 }));
    const bridge = {
      resolveAgentPlatform: vi
        .fn()
        .mockResolvedValue({ listAgentRunOutputs: listOutputsMock }),
    } as unknown as WorkbenchSdkBridge;
    const { db } = createDbStub();
    const adapter = new WorkbenchPlatformAdapter(
      createConfigMock(),
      bridge,
      db as never,
    );

    await expect(adapter.listExecutionOutputs('9001')).rejects.toBeInstanceOf(
      PlatformIntegrationError,
    );
  });

  it('离线委托请求遇 401 时驱逐缓存并单次刷新重试', async () => {
    const getAgentRunMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 0,
            data: { conversationId: '8001', runId: '9001', status: 'completed', answer: '{}' },
          }),
          { status: 200 },
        ),
      );
    const evictDelegatedCaller = vi.fn();
    const bridge = {
      resolveAgentPlatform: vi.fn().mockResolvedValue({ getAgentRun: getAgentRunMock }),
      evictDelegatedCaller,
    } as unknown as WorkbenchSdkBridge;
    const { db } = createDbStub({ idempotencyKey: 'k1', remoteRunId: '9001' });
    const adapter = new WorkbenchPlatformAdapter(
      createConfigMock(),
      bridge,
      db as never,
    );

    const res = await adapter.getExecution('9001', { offlineGrantId: 'grant-1' });
    expect(res.status).toBe('succeeded');
    expect(evictDelegatedCaller).toHaveBeenCalledWith('grant-1');
    expect(getAgentRunMock).toHaveBeenCalledTimes(2);
  });

  it('cancelExecution 在未显式传 caller 时自动恢复持久化 delegationGrantId', async () => {
    const cancelAgentRunMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 200 }));
    const resolveAgentPlatform = vi
      .fn()
      .mockResolvedValue({ cancelAgentRun: cancelAgentRunMock });
    const bridge = { resolveAgentPlatform } as unknown as WorkbenchSdkBridge;
    const { db } = createDbStub({
      remoteRunId: '9001',
      authMode: 'offline_delegation',
      delegationGrantId: 'grant-stored-1',
    });
    const adapter = new WorkbenchPlatformAdapter(
      createConfigMock(),
      bridge,
      db as never,
    );

    await adapter.cancelExecution('9001', '用户终止');
    expect(resolveAgentPlatform).toHaveBeenCalledWith(
      { offlineGrantId: 'grant-stored-1' },
      ['agents.invoke'],
    );
  });

  it('executeAgent 在平台返回 404 时抛出 RESOURCE_NOT_FOUND 并写入 failed 记录', async () => {
    const invokeAgentMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: 404,
          message: 'Public agent or conversation unavailable',
          data: null,
        }),
        { status: 404 },
      ),
    );
    const bridge = {
      resolveAgentPlatform: vi.fn().mockResolvedValue({ invokeAgent: invokeAgentMock }),
    } as unknown as WorkbenchSdkBridge;
    const { db, updates } = createDbStub();
    const adapter = new WorkbenchPlatformAdapter(
      createConfigMock(),
      bridge,
      db as never,
    );

    await expect(
      adapter.executeAgent({
        agentId: 'calc-agent',
        instruction: 'hi',
        idempotencyKey: 'wf-1:node_a:0',
      }),
    ).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
      retryable: false,
      message: expect.stringContaining('calc-agent'),
    });
    expect(updates).toContainEqual(
      expect.objectContaining({
        status: 'failed',
        lastError: expect.stringContaining('calc-agent'),
      }),
    );
  });

  it('getExecution 在远端 failed 且带 errorMessage 时透传脱敏失败原因', async () => {
    const getAgentRunMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: 0,
          data: {
            conversationId: '8001',
            runId: '9001',
            status: 'failed',
            errorCode: 'MODEL_ERROR',
            errorMessage: '模型额度不足 https://internal.local/quota',
          },
        }),
        { status: 200 },
      ),
    );
    const bridge = {
      resolveAgentPlatform: vi.fn().mockResolvedValue({ getAgentRun: getAgentRunMock }),
    } as unknown as WorkbenchSdkBridge;
    const { db } = createDbStub({ idempotencyKey: 'k1', remoteRunId: '9001' });
    const adapter = new WorkbenchPlatformAdapter(
      createConfigMock(),
      bridge,
      db as never,
    );

    const res = await adapter.getExecution('9001');
    expect(res.status).toBe('failed');
    expect(res.error).toContain('模型额度不足');
    expect(res.error).not.toContain('https://internal.local');
  });

  it('parseEnvelope 遇到 code !== 0 时抛出 INVALID_REQUEST 并保留脱敏 message', async () => {
    const listAgentsMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: 40001,
          message: 'cursor 参数无效',
          data: null,
        }),
        { status: 200 },
      ),
    );
    const bridge = {
      resolveAgentPlatform: vi.fn().mockResolvedValue({ listAgents: listAgentsMock }),
    } as unknown as WorkbenchSdkBridge;
    const { db } = createDbStub();
    const adapter = new WorkbenchPlatformAdapter(
      createConfigMock(),
      bridge,
      db as never,
    );

    await expect(adapter.listAgents()).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
      message: 'cursor 参数无效',
    });
  });

  it('getExecution 在 status=running 且带 interactionRequired=true（自动批准过渡态）时保持 running，仅 waiting_human 才返回 failed', async () => {
    const getAgentRunMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 0,
            data: {
              conversationId: '8001',
              runId: '9001',
              status: 'running',
              interactionRequired: true,
            },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 0,
            data: {
              conversationId: '8001',
              runId: '9001',
              status: 'waiting_human',
              interactionRequired: true,
            },
          }),
          { status: 200 },
        ),
      );

    const bridge = {
      resolveAgentPlatform: vi.fn().mockResolvedValue({ getAgentRun: getAgentRunMock }),
    } as unknown as WorkbenchSdkBridge;
    const { db } = createDbStub({ idempotencyKey: 'k1', remoteRunId: '9001' });
    const adapter = new WorkbenchPlatformAdapter(
      createConfigMock(),
      bridge,
      db as never,
    );

    const r1 = await adapter.getExecution('9001');
    expect(r1.status).toBe('running');
    expect(r1.interactionRequired).toBe(true);

    const r2 = await adapter.getExecution('9001');
    expect(r2.status).toBe('failed');
    expect(r2.interactionRequired).toBe(true);
  });

  it('listExecutionEvents 透传 includeRichEvents 并正确归一化嵌套 tool 与 message.delta', async () => {
    const listAgentRunEventsMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: 0,
          data: {
            items: [
              {
                eventId: 'ev-1',
                runId: '9001',
                type: 'tool.started',
                tool: {
                  name: 'workbench_action_execute',
                  executionId: 'exec-1',
                  displayName: 'Studio · 读取文件',
                },
              },
              {
                eventId: 'ev-2',
                runId: '9001',
                type: 'tool.completed',
                tool: {
                  name: 'workbench_action_execute',
                  executionId: 'exec-1',
                  actionKey: 'app.studio.read',
                  durationMs: 128,
                  result: { success: true },
                },
              },
              {
                eventId: 'ev-3',
                runId: '9001',
                type: 'message.delta',
                message: { id: 'msg-1', index: 2, delta: 'world' },
              },
            ],
            nextCursor: null,
            hasMore: false,
          },
        }),
        { status: 200 },
      ),
    );
    const bridge = {
      resolveAgentPlatform: vi
        .fn()
        .mockResolvedValue({ listAgentRunEvents: listAgentRunEventsMock }),
    } as unknown as WorkbenchSdkBridge;
    const { db } = createDbStub();
    const adapter = new WorkbenchPlatformAdapter(
      createConfigMock(),
      bridge,
      db as never,
    );

    const page = await adapter.listExecutionEvents('9001', {
      includeRichEvents: true,
      limit: 50,
    });
    expect(listAgentRunEventsMock).toHaveBeenCalledWith('9001', {
      includeRichEvents: true,
      limit: 50,
    });
    expect(page.items[0]).toMatchObject({
      type: 'tool.started',
      toolCallId: 'exec-1',
      toolKey: 'workbench_action_execute',
      displayName: 'Studio · 读取文件',
    });
    expect(page.items[1]).toMatchObject({
      type: 'tool.completed',
      toolCallId: 'exec-1',
      actionKey: 'app.studio.read',
      durationMs: 128,
      resultSummary: { success: true },
    });
    expect((page.items[1] as { resultSummary?: { imageCount?: number } }).resultSummary?.imageCount).toBeUndefined();
    expect(page.items[2]).toMatchObject({
      type: 'message.delta',
      messageId: 'msg-1',
      messageIndex: 2,
      delta: 'world',
    });
  });

  it('listConversationTurns 校验 UUID v4 并解析平台历史轮次', async () => {
    const listTurnsMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: 0,
          data: {
            items: [
              { runId: '9001', status: 'completed', question: 'Q1', answer: 'A1' },
            ],
            nextCursor: null,
            hasMore: false,
          },
        }),
        { status: 200 },
      ),
    );
    const bridge = {
      resolveAgentPlatform: vi
        .fn()
        .mockResolvedValue({ listConversationTurns: listTurnsMock }),
    } as unknown as WorkbenchSdkBridge;
    const { db } = createDbStub();
    const adapter = new WorkbenchPlatformAdapter(
      createConfigMock(),
      bridge,
      db as never,
    );

    const invalidRes = await adapter.listConversationTurns('not-a-uuid');
    expect(invalidRes.items).toEqual([]);
    expect(listTurnsMock).not.toHaveBeenCalled();

    const convId = 'ccdef493-c25e-4fa6-b49f-89fd790ee485';
    const validRes = await adapter.listConversationTurns(convId, { limit: 20 });
    expect(listTurnsMock).toHaveBeenCalledWith(convId, { limit: 20 });
    expect(validRes.items).toEqual([
      { runId: '9001', status: 'completed', question: 'Q1', answer: 'A1' },
    ]);
  });

  it('executeAgent 在 isolated 模式下显式传入 sessionId（人工确认续跑）时仍透传 conversationId', async () => {
    const invokeAgentMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: 0,
          data: { conversationId: 'conv-resume-1', runId: '9002', status: 'queued' },
        }),
        { status: 200 },
      ),
    );
    const bridge = {
      resolveAgentPlatform: vi.fn().mockResolvedValue({ invokeAgent: invokeAgentMock }),
      getWorkbenchOrigin: () => 'https://wb.local',
    } as unknown as WorkbenchSdkBridge;
    const { db } = createDbStub();
    const adapter = new WorkbenchPlatformAdapter(
      createConfigMock(),
      bridge,
      db as never,
    );

    await adapter.executeAgent({
      agentId: 'oa-agent',
      instruction: '继续审批',
      session: 'isolated',
      sessionId: 'conv-resume-1',
      idempotencyKey: 'wf-1:node_a:human:1',
    });

    expect(invokeAgentMock).toHaveBeenCalledWith(
      'oa-agent',
      expect.objectContaining({ conversationId: 'conv-resume-1' }),
      'wf-1:node_a:human:1',
    );
  });
});
