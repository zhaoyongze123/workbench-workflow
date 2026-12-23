import { describe, expect, it } from 'vitest';
import type { EditorCanvasDocument } from './canvas';
import type { WorkbenchBusinessConfig } from './business';
import {
  CompileValidationError,
  UnsupportedCompileFeatureError,
  compileWorkflowDraft,
} from './compiler';
import {
  compileStructuredRef,
  extractReferencesFromTemplate,
  parseReferenceExpression,
  findInvalidReferences,
} from './refs';
import { validateValueAgainstSchema } from './schema';

function linearDraft() {
  const canvas: EditorCanvasDocument = {
    nodes: [
      { id: 'start', kind: 'start', label: 'Start', position: { x: 0, y: 0 } },
      { id: 'agent_a', kind: 'agent', label: 'Agent A', position: { x: 100, y: 0 } },
      { id: 'agent_b', kind: 'agent', label: 'Agent B', position: { x: 200, y: 0 } },
      { id: 'end', kind: 'end', label: 'End', position: { x: 300, y: 0 } },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'agent_a' },
      { id: 'e2', source: 'agent_a', target: 'agent_b' },
      { id: 'e3', source: 'agent_b', target: 'end' },
    ],
  };
  const business: WorkbenchBusinessConfig = {
    nodes: {
      start: {
        kind: 'start',
        inputSchema: [{ name: 'topic', type: 'string', required: true, description: '主题' }],
      },
      agent_a: {
        kind: 'agent',
        agentCode: 'calc-agent',
        instruction: '根据主题 ${workflow.input.topic} 给出要点',
        inputs: { topic: '${workflow.input.topic}' },
        outputSchema: [{ name: 'summary', type: 'string', required: true }],
      },
      agent_b: {
        kind: 'agent',
        agentCode: 'review-agent',
        instruction: '基于 ${agent_a.output.summary} 给出最终答案',
        inputs: { upstream: '${agent_a.output.summary}' },
        outputSchema: [{ name: 'answer', type: 'string', required: true }],
      },
      end: {
        kind: 'end',
        outputs: [
          { name: 'summary', value: '${agent_a.output.summary}' },
          { name: 'answer', value: '${agent_b.output.answer}' },
        ],
      },
    },
  };
  return { canvas, business };
}

describe('refs', () => {
  it('结构化引用与原生表达式双向对齐', () => {
    expect(compileStructuredRef({ kind: 'workflowInput', path: ['topic'] })).toBe(
      '${workflow.input.topic}',
    );
    expect(compileStructuredRef({ kind: 'nodeOutput', nodeId: 'agent_a', path: ['summary'] })).toBe(
      '${agent_a.output.summary}',
    );
    expect(compileStructuredRef({ kind: 'loopItem', loopNodeId: 'loop_1', path: ['name'] })).toBe(
      '${loop_1.output.loopItem.name}',
    );
    expect(compileStructuredRef({ kind: 'loopIndex', loopNodeId: 'loop_1' })).toBe(
      '${loop_1.output.loopIndex}',
    );

    const refs = extractReferencesFromTemplate('先用 ${agent_a.output.summary}，再看 ${workflow.input.topic}');
    expect(refs.map((r) => [r.kind, r.nodeId, r.path])).toEqual([
      ['nodeOutput', 'agent_a', ['summary']],
      ['workflowInput', undefined, ['topic']],
    ]);
    expect(parseReferenceExpression('agent_b.output.answer').kind).toBe('nodeOutput');
    expect(findInvalidReferences('${unknown.output.x}', ['${agent_a.output.summary}'])).toEqual([
      '${unknown.output.x}',
    ]);
  });
});

describe('compileWorkflowDraft', () => {
  it('线性 Start → Agent A → Agent B → End 编译为原生 WorkflowDef', () => {
    const { canvas, business } = linearDraft();
    const compiled = compileWorkflowDraft({ workflowId: 'demo', version: 1, canvas, business });

    expect(compiled.workflowDef.name).toBe('ww_demo');
    expect(compiled.workflowDef.version).toBe(1);
    expect(compiled.workflowDef.schemaVersion).toBe(2);
    expect(compiled.workflowDef.inputParameters).toEqual(['topic']);
    expect(compiled.workflowDef.tasks).toHaveLength(2);
    expect(compiled.workflowDef.tasks[0]).toMatchObject({
      name: 'workbench_agent',
      taskReferenceName: 'agent_a',
      type: 'SIMPLE',
      inputParameters: {
        agentCode: 'calc-agent',
        instruction: '根据主题 ${workflow.input.topic} 给出要点',
      },
    });
    expect(compiled.workflowDef.tasks[1]).toMatchObject({
      taskReferenceName: 'agent_b',
      inputParameters: {
        instruction: '基于 ${agent_a.output.summary} 给出最终答案',
        inputs: { upstream: '${agent_a.output.summary}' },
      },
    });
    expect(compiled.workflowDef.outputParameters).toEqual({
      summary: '${agent_a.output.summary}',
      answer: '${agent_b.output.answer}',
    });
    expect(compiled.taskDef.name).toBe('workbench_agent');
  });

  it('引用不可见变量时拒绝发布', () => {
    const { canvas, business } = linearDraft();
    const agentB = business.nodes.agent_b;
    if (agentB?.kind !== 'agent') throw new Error('unexpected');
    agentB.instruction = '引用不存在的字段 ${agent_a.output.missing}';
    expect(() =>
      compileWorkflowDraft({ workflowId: 'demo', version: 1, canvas, business }),
    ).toThrowError(CompileValidationError);
  });

  it('未实现的控制节点显式报错而不是伪造编译结果', () => {
    const { canvas, business } = linearDraft();
    canvas.nodes.splice(2, 0, {
      id: 'cond',
      kind: 'condition',
      label: '条件',
      position: { x: 150, y: 0 },
    });
    canvas.edges = [
      { id: 'e1', source: 'start', target: 'agent_a' },
      { id: 'e2', source: 'agent_a', target: 'cond' },
      { id: 'e3', source: 'cond', target: 'agent_b' },
    ];
    business.nodes.cond = {
      kind: 'condition',
      branches: [
        {
          id: 'yes',
          label: '是',
          rule: {
            combinator: 'all',
            conditions: [
              {
                left: { kind: 'workflowInput', path: ['topic'] },
                operator: 'isNotEmpty',
              },
            ],
          },
        },
      ],
    };
    expect(() =>
      compileWorkflowDraft({ workflowId: 'demo', version: 1, canvas, business }),
    ).toThrowError(UnsupportedCompileFeatureError);
  });
});

describe('schema validation', () => {
  it('真实返回值不满足输出约定时报出字段路径', () => {
    const issues = validateValueAgainstSchema(
      { summary: 123 },
      [{ name: 'summary', type: 'string', required: true }],
    );
    expect(issues).toEqual([{ path: ['summary'], message: '期望 string，实际为 number' }]);
  });
});
