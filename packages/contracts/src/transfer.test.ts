import { describe, expect, it } from 'vitest';
import {
  WORKFLOW_EXPORT_FORMAT,
  WORKFLOW_EXPORT_SCHEMA_VERSION,
  buildWorkflowExportDocument,
  collectReferencedAgentCodes,
  parseWorkflowImportPayload,
  sanitizeTriggerConfigForTransfer,
} from './transfer.js';

const sampleCanvas = {
  nodes: [
    { id: 'start', kind: 'start' as const, label: '开始', position: { x: 0, y: 0 } },
    {
      id: 'agent_1',
      kind: 'agent' as const,
      label: '内容撰写',
      position: { x: 240, y: 0 },
    },
    { id: 'end', kind: 'end' as const, label: '结束', position: { x: 480, y: 0 } },
  ],
  edges: [
    { id: 'e1', source: 'start', target: 'agent_1' },
    { id: 'e2', source: 'agent_1', target: 'end' },
  ],
};

const sampleBusiness = {
  nodes: {
    start: {
      kind: 'start' as const,
      inputSchema: [{ name: 'topic', type: 'string' as const, required: true }],
    },
    agent_1: {
      kind: 'agent' as const,
      agentCode: 'writer-agent',
      instruction: '根据 {{start.topic}} 撰写业务日报',
      inputs: {},
      outputSchema: [{ name: 'report', type: 'string' as const, required: true }],
    },
    end: {
      kind: 'end' as const,
      outputs: [{ name: 'report', value: '{{agent_1.report}}' }],
    },
  },
};

describe('workflow export/import transfer contracts', () => {
  it('strips sensitive trigger secrets while preserving reusable fields', () => {
    const doc = buildWorkflowExportDocument({
      name: '业务日报自动生成',
      canvas: sampleCanvas,
      business: sampleBusiness,
      triggers: [
        {
          name: '每日早间触发',
          type: 'schedule',
          config: {
            cronExpression: '0 9 * * *',
            zoneId: 'Asia/Shanghai',
            staticInput: { topic: '每日经营汇总' },
          },
        },
        {
          name: '外部 Webhook',
          type: 'webhook',
          config: {
            secret: 'whsec_super_secret',
            token: 'tok_should_not_leak',
            headers: { Authorization: 'Bearer abc' },
            inputMapping: { topic: { source: 'payload', path: 'data.topic' } },
          },
        },
      ],
    });

    expect(doc.format).toBe(WORKFLOW_EXPORT_FORMAT);
    expect(doc.schemaVersion).toBe(WORKFLOW_EXPORT_SCHEMA_VERSION);
    expect(doc.workflow.name).toBe('业务日报自动生成');
    expect(doc.triggers).toHaveLength(2);
    expect(doc.triggers[0].config.cronExpression).toBe('0 9 * * *');
    expect('secret' in doc.triggers[1].config).toBe(false);
    expect('token' in doc.triggers[1].config).toBe(false);
    expect('headers' in doc.triggers[1].config).toBe(false);
    expect(doc.triggers[1].config.inputMapping).toEqual({
      topic: { source: 'payload', path: 'data.topic' },
    });
  });

  it('recursively strips nested credentials', () => {
    const cleaned = sanitizeTriggerConfigForTransfer({
      cronExpression: '0 8 * * 1-5',
      nested: {
        apiKey: 'sk-1234',
        authorization: 'Bearer xyz',
        keep: 'ok',
      },
    });

    expect(cleaned).toEqual({
      cronExpression: '0 8 * * 1-5',
      nested: { keep: 'ok' },
    });
  });

  it('accepts both direct documents and wrapped payloads and rejects invalid schemas', () => {
    const exported = buildWorkflowExportDocument({
      name: '草稿流程',
      canvas: sampleCanvas,
      business: sampleBusiness,
    });

    const direct = parseWorkflowImportPayload(exported);
    expect(direct.success).toBe(true);
    if (direct.success) {
      expect(direct.definition.workflow.name).toBe('草稿流程');
    }

    const wrapped = parseWorkflowImportPayload({
      name: '重命名导入流程',
      definition: exported,
    });
    expect(wrapped.success).toBe(true);
    if (wrapped.success) {
      expect(wrapped.nameOverride).toBe('重命名导入流程');
    }

    const badVersion = parseWorkflowImportPayload({
      ...exported,
      schemaVersion: 99,
    });
    expect(badVersion.success).toBe(false);

    const extraFields = parseWorkflowImportPayload({
      ...exported,
      credentials: { apiKey: 'leak' },
    });
    expect(extraFields.success).toBe(false);
  });

  it('collects referenced agent codes from both agent and supervisor nodes', () => {
    const refs = collectReferencedAgentCodes({
      nodes: {
        ...sampleBusiness.nodes,
        sup_1: {
          kind: 'supervisor',
          goal: '协调完成分析',
          allowedAgents: ['analyst-agent', 'reviewer-agent'],
          maxSteps: 5,
        },
      },
    });

    expect(refs).toEqual([
      { nodeId: 'agent_1', agentCode: 'writer-agent' },
      { nodeId: 'sup_1', agentCode: 'analyst-agent' },
      { nodeId: 'sup_1', agentCode: 'reviewer-agent' },
    ]);
  });
});
