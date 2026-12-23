import { describe, expect, it } from 'vitest';
import type { EditorCanvasDocument } from './canvas';
import type { WorkbenchBusinessConfig } from './business';
import { CompileValidationError, compileWorkflowDraft } from './compiler';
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

  it('Condition 分支编译为 SWITCH decisionCases/defaultCase，并正确汇聚', () => {
    const { canvas, business } = linearDraft();
    canvas.nodes = [
      { id: 'start', kind: 'start', label: 'Start', position: { x: 0, y: 0 } },
      { id: 'agent_a', kind: 'agent', label: 'Agent A', position: { x: 100, y: 0 } },
      { id: 'cond', kind: 'condition', label: '审核', position: { x: 200, y: 0 } },
      { id: 'agent_b', kind: 'agent', label: 'Agent B', position: { x: 300, y: 0 } },
      { id: 'end', kind: 'end', label: 'End', position: { x: 400, y: 0 } },
    ];
    canvas.edges = [
      { id: 'e1', source: 'start', target: 'agent_a' },
      { id: 'e2', source: 'agent_a', target: 'cond' },
      { id: 'e3', source: 'cond', target: 'agent_b', sourceHandle: 'yes' },
      { id: 'e4', source: 'cond', target: 'end', sourceHandle: 'no' },
      { id: 'e5', source: 'agent_b', target: 'end' },
    ];
    business.nodes = {
      start: {
        kind: 'start',
        inputSchema: [{ name: 'topic', type: 'string', required: true }],
      },
      agent_a: {
        kind: 'agent',
        agentCode: 'calc-agent',
        instruction: '处理 ${workflow.input.topic}',
        outputSchema: [{ name: 'summary', type: 'string', required: true }],
      },
      cond: {
        kind: 'condition',
        defaultBranchId: 'no',
        branches: [
          {
            id: 'yes',
            label: '通过',
            rule: {
              combinator: 'all',
              conditions: [
                {
                  left: { kind: 'nodeOutput', nodeId: 'agent_a', path: ['summary'] },
                  operator: 'isNotEmpty',
                },
              ],
            },
          },
          {
            id: 'no',
            label: '默认',
            rule: {
              combinator: 'any',
              conditions: [
                {
                  left: { kind: 'literal', value: '' },
                  operator: 'isNotEmpty',
                },
              ],
            },
          },
        ],
      },
      agent_b: {
        kind: 'agent',
        agentCode: 'review-agent',
        instruction: '复核 ${agent_a.output.summary}',
        outputSchema: [{ name: 'answer', type: 'string', required: true }],
      },
      end: {
        kind: 'end',
        outputs: [{ name: 'summary', value: '${agent_a.output.summary}' }],
      },
    };
    const compiled = compileWorkflowDraft({ workflowId: 'demo', version: 1, canvas, business });
    expect(compiled.workflowDef.tasks).toHaveLength(2);
    const switchTask = compiled.workflowDef.tasks[1] as Record<string, unknown>;
    expect(switchTask).toMatchObject({
      taskReferenceName: 'cond',
      type: 'SWITCH',
      evaluatorType: 'javascript',
      inputParameters: { p0: '${agent_a.output.summary}' },
      decisionCases: {
        yes: [expect.objectContaining({ taskReferenceName: 'agent_b' })],
      },
      defaultCase: [],
    });
    expect(String(switchTask.expression)).toContain('return "yes"');
    expect(String(switchTask.expression)).toContain('return "no"');
  });

  it('Parallel/Join 编译为 FORK_JOIN + JOIN，并拒绝未原生支持的 waitFor=any', () => {
    const canvas: EditorCanvasDocument = {
      nodes: [
        { id: 'start', kind: 'start', label: 'Start', position: { x: 0, y: 0 } },
        { id: 'parallel_1', kind: 'parallel', label: '并行', position: { x: 100, y: 0 } },
        { id: 'agent_a', kind: 'agent', label: 'A', position: { x: 200, y: 0 } },
        { id: 'agent_b', kind: 'agent', label: 'B', position: { x: 200, y: 100 } },
        { id: 'join_1', kind: 'join', label: '汇聚', position: { x: 300, y: 0 } },
        { id: 'end', kind: 'end', label: 'End', position: { x: 400, y: 0 } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'parallel_1' },
        { id: 'e2', source: 'parallel_1', target: 'agent_a', sourceHandle: 'a' },
        { id: 'e3', source: 'parallel_1', target: 'agent_b', sourceHandle: 'b' },
        { id: 'e4', source: 'agent_a', target: 'join_1' },
        { id: 'e5', source: 'agent_b', target: 'join_1' },
        { id: 'e6', source: 'join_1', target: 'end' },
      ],
    };
    const business: WorkbenchBusinessConfig = {
      nodes: {
        start: {
          kind: 'start',
          inputSchema: [{ name: 'topic', type: 'string', required: true }],
        },
        parallel_1: { kind: 'parallel' },
        agent_a: {
          kind: 'agent',
          agentCode: 'calc-agent',
          instruction: 'A ${workflow.input.topic}',
        },
        agent_b: {
          kind: 'agent',
          agentCode: 'review-agent',
          instruction: 'B ${workflow.input.topic}',
        },
        join_1: { kind: 'join', waitFor: 'all' },
        end: { kind: 'end', outputs: [] },
      },
    };
    const compiled = compileWorkflowDraft({ workflowId: 'demo', version: 1, canvas, business });
    expect(compiled.workflowDef.tasks).toHaveLength(2);
    expect(compiled.workflowDef.tasks[0]).toMatchObject({
      taskReferenceName: 'parallel_1',
      type: 'FORK_JOIN',
      forkTasks: [
        [expect.objectContaining({ taskReferenceName: 'agent_a' })],
        [expect.objectContaining({ taskReferenceName: 'agent_b' })],
      ],
    });
    expect(compiled.workflowDef.tasks[1]).toMatchObject({
      taskReferenceName: 'join_1',
      type: 'JOIN',
      joinOn: ['agent_a', 'agent_b'],
    });

    business.nodes.join_1 = { kind: 'join', waitFor: 'any' };
    expect(() =>
      compileWorkflowDraft({ workflowId: 'demo', version: 1, canvas, business }),
    ).toThrowError(CompileValidationError);
  });

  it('Loop 编译为 DO_WHILE，携带循环体与最大次数条件', () => {
    const canvas: EditorCanvasDocument = {
      nodes: [
        { id: 'start', kind: 'start', label: 'Start', position: { x: 0, y: 0 } },
        { id: 'loop_1', kind: 'loop', label: '循环', position: { x: 100, y: 0 } },
        { id: 'body_1', kind: 'agent', label: '循环体', position: { x: 200, y: 0 }, parentId: 'loop_1' },
        { id: 'end', kind: 'end', label: 'End', position: { x: 300, y: 0 } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'loop_1' },
        { id: 'e2', source: 'loop_1', target: 'body_1', sourceHandle: 'body' },
        { id: 'e3', source: 'body_1', target: 'loop_1' },
        { id: 'e4', source: 'loop_1', target: 'end', sourceHandle: 'next' },
      ],
    };
    const business: WorkbenchBusinessConfig = {
      nodes: {
        start: {
          kind: 'start',
          inputSchema: [{ name: 'topic', type: 'string', required: true }],
        },
        loop_1: {
          kind: 'loop',
          mode: 'collection',
          collection: '${workflow.input.topic}',
          maxIterations: 3,
        },
        body_1: {
          kind: 'agent',
          agentCode: 'calc-agent',
          instruction: '执行循环任务',
        },
        end: { kind: 'end', outputs: [] },
      },
    };
    const compiled = compileWorkflowDraft({ workflowId: 'demo', version: 1, canvas, business });
    expect(compiled.workflowDef.tasks).toHaveLength(1);
    expect(compiled.workflowDef.tasks[0]).toMatchObject({
      taskReferenceName: 'loop_1',
      type: 'DO_WHILE',
      items: '${workflow.input.topic}',
      loopOver: [expect.objectContaining({ taskReferenceName: 'body_1' })],
    });
    expect(String((compiled.workflowDef.tasks[0] as Record<string, unknown>).loopCondition)).toContain(
      "< 3",
    );
  });

  it('Human 与 Supervisor 分别编译为 HUMAN 与独立 Worker 任务', () => {
    const canvas: EditorCanvasDocument = {
      nodes: [
        { id: 'start', kind: 'start', label: 'Start', position: { x: 0, y: 0 } },
        { id: 'human_1', kind: 'human', label: '人工确认', position: { x: 100, y: 0 } },
        { id: 'supervisor_1', kind: 'supervisor', label: '主管调度', position: { x: 200, y: 0 } },
        { id: 'end', kind: 'end', label: 'End', position: { x: 300, y: 0 } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'human_1' },
        { id: 'e2', source: 'human_1', target: 'supervisor_1' },
        { id: 'e3', source: 'supervisor_1', target: 'end' },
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
          title: '人工确认',
          description: '确认主题 ${workflow.input.topic}',
          assigneeRoles: ['reviewer'],
          outputSchema: [{ name: 'approved', type: 'boolean', required: true }],
        },
        supervisor_1: {
          kind: 'supervisor',
          goal: '完成 ${workflow.input.topic} 的汇总',
          allowedAgents: ['calc-agent', 'review-agent'],
          maxSteps: 2,
          outputSchema: [{ name: 'final', type: 'string', required: true }],
        },
        end: {
          kind: 'end',
          outputs: [
            { name: 'approved', value: '${human_1.output.approved}' },
            { name: 'final', value: '${supervisor_1.output.final}' },
          ],
        },
      },
    };
    const compiled = compileWorkflowDraft({ workflowId: 'demo', version: 1, canvas, business });
    expect(compiled.workflowDef.tasks).toHaveLength(2);
    expect(compiled.workflowDef.tasks[0]).toMatchObject({
      taskReferenceName: 'human_1',
      type: 'HUMAN',
    });
    expect(compiled.workflowDef.tasks[1]).toMatchObject({
      taskReferenceName: 'supervisor_1',
      type: 'SIMPLE',
      name: 'workbench_supervisor',
    });
    expect(compiled.taskDefs.map((def) => def.name)).toEqual([
      'workbench_agent',
      'workbench_supervisor',
    ]);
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
