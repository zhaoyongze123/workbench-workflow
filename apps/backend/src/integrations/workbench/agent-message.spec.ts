import { describe, expect, it } from 'vitest';
import {
  buildAgentUserMessage,
  parseAgentOutputText,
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
    expect(msg).toContain('禁止向用户反问或等待人工交互确认');
    expect(msg).toContain('只输出一个合法的纯 JSON 对象');
    expect(msg).toContain('number 不加引号');
    expect(msg).toContain('"_blocked": true');
  });

  it('buildAgentUserMessage 在无 outputSchema 时仍附带后台非交互与纯 JSON 约束', () => {
    const msg = buildAgentUserMessage({
      agentId: 'wf-helper',
      instruction: '总结任务',
    });

    expect(msg).toContain('[执行与输出协议]');
    expect(msg).toContain('禁止向用户反问或等待人工交互确认');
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
});
