import { describe, expect, it } from 'vitest';
import {
  buildAgentUserMessage,
  buildHumanReplyMessage,
  parseAgentOutputText,
  parseNeedHumanPayload,
} from './agent-message.js';

describe('agent-message', () => {
  it('buildAgentUserMessage 剥离 outputSchema 内部 UUID 并附带后台非交互与纯 JSON 协议', () => {
    const msg = buildAgentUserMessage({
      agentId: 'wf-data-collector',
      instruction: '采集 Studio 资产',
      upstreamHandoff: { prev: { count: 1 } },
      input: { limit: 10 },
      outputSchema: [
        {
          id: 'editor-uuid-1',
          name: 'sourceCount',
          label: '条数',
          type: 'number',
          required: true,
        },
        {
          id: 'editor-uuid-2',
          name: 'detail',
          type: 'object',
          fields: [
            {
              id: 'editor-uuid-3',
              name: 'passed',
              type: 'boolean',
              required: true,
            },
          ],
        },
      ],
    });

    expect(msg).not.toContain('editor-uuid-1');
    expect(msg).not.toContain('editor-uuid-2');
    expect(msg).not.toContain('editor-uuid-3');
    expect(msg).toContain('"sourceCount"');
    expect(msg).toContain('"passed"');
    expect(msg).toContain('[执行与输出协议]');
    expect(msg).toContain('禁止在纯文本中反问或等待聊天窗口交互');
    expect(msg).toContain('禁止调用 request_user_input');
    expect(msg).toContain('只输出一个合法的纯 JSON 对象');
    expect(msg).toContain('number 不加引号');
    expect(msg).toContain('"_blocked": true');
    expect(msg).toContain('"_needHuman": true');
  });

  it('buildAgentUserMessage 在无 outputSchema 时仍附带后台非交互与纯 JSON 约束', () => {
    const msg = buildAgentUserMessage({
      agentId: 'wf-helper',
      instruction: '总结任务',
    });

    expect(msg).toContain('[执行与输出协议]');
    expect(msg).toContain('禁止在纯文本中反问或等待聊天窗口交互');
    expect(msg).toContain('禁止调用 request_user_input');
    expect(msg).toContain('只输出一个包含实际结果的合法纯 JSON 对象');
  });

  it('parseAgentOutputText 正确解析纯 JSON、代码块包裹 JSON 与纯文本回退', () => {
    expect(parseAgentOutputText('{"passed":true,"sourceCount":2}')).toEqual({
      passed: true,
      sourceCount: 2,
    });
    expect(parseAgentOutputText('```json\n{"ok":true}\n```')).toEqual({
      ok: true,
    });
    expect(parseAgentOutputText('普通文本结论')).toEqual({
      data: '普通文本结论',
    });
  });

  it('parseNeedHumanPayload 兼容对象/字符串选项并裁剪上限', () => {
    expect(parseNeedHumanPayload({ ok: true })).toBeNull();

    const parsed = parseNeedHumanPayload({
      _needHuman: true,
      _question: '请选择成本中心或补充说明',
      _options: [
        { label: '研发部', value: 'rd' },
        '市场部',
      ],
      _allowCustomInput: true,
      _inputPlaceholder: '请输入补充说明',
    });

    expect(parsed).toEqual({
      question: '请选择成本中心或补充说明',
      options: [
        { label: '研发部', value: 'rd' },
        { label: '市场部', value: '市场部' },
      ],
      allowCustomInput: true,
      inputPlaceholder: '请输入补充说明',
    });
  });

  it('buildHumanReplyMessage 构造包含人工选择与自定义输入及输出约定的续聊消息', () => {
    const msg = buildHumanReplyMessage({
      question: '请选择成本中心',
      selectedOptionLabel: '研发部',
      selectedOptionValue: 'rd',
      customInput: '按 Q4 预算归集',
      outputSchema: [{ name: 'approved', type: 'boolean', required: true }],
    });

    expect(msg).toContain('[人工确认回复]');
    expect(msg).toContain('禁止调用 request_user_input');
    expect(msg).toContain('选择方案：研发部（rd）');
    expect(msg).toContain('补充说明/自定义输入：按 Q4 预算归集');
    expect(msg).toContain('"approved"');
  });

  it('buildAgentUserMessage 仅在上游存在 _artifacts 时按需注入文件产物提示与 workflow.fetchArtifact 指引', () => {
    const plainMsg = buildAgentUserMessage({
      agentId: 'wf-helper',
      instruction: '汇总数据',
      upstreamHandoff: { step1: { output: { count: 3 } } },
    });
    expect(plainMsg).not.toContain('[上游可用文件产物]');
    expect(plainMsg).not.toContain('workflow.fetchArtifact');

    const withArtifactMsg = buildAgentUserMessage({
      agentId: 'wf-helper',
      instruction: '读取上游 Excel 报表',
      upstreamHandoff: {
        collect: {
          output: {
            summary: 'ok',
            _artifacts: [
              {
                ref: 'art_112233',
                fileName: 'orders.xlsx',
                mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                sizeBytes: 2048,
              },
            ],
          },
        },
      },
    });
    expect(withArtifactMsg).toContain('[上游可用文件产物]');
    expect(withArtifactMsg).toContain('"ref": "art_112233"');
    expect(withArtifactMsg).toContain('workflow.fetchArtifact');
  });
});
