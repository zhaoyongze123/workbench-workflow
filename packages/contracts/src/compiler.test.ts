import { describe, expect, it } from 'vitest';
import type { EditorCanvasDocument } from './canvas';
import type { WorkbenchBusinessConfig } from './business';
import { CompileValidationError, compileWorkflowDraft, getAgentHandoffSources } from './compiler';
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
  it('拒绝清洗后产生相同物理变量键的不同循环逻辑变量', () => {
    const { canvas, business } = linearDraft();
    canvas.nodes.push({ id: 'loop_1', kind: 'loop', label: 'Loop', position: { x: 0, y: 80 } });
    business.nodes.loop_1 = {
      kind: 'loop',
      mode: 'collection',
      collection: '${workflow.input.items}',
      maxIterations: 2,
      variables: [
        { name: 'a-b', type: 'string', initialValue: 'x' },
        { name: 'a_b', type: 'string', initialValue: 'y' },
      ],
    };

    expect(() => compileWorkflowDraft({ workflowId: 'demo', version: 1, canvas, business })).toThrow(
      /控制节点变量物理键冲突/,
    );
  });

  it.each(['loop', 'condition', 'join'] as const)('拒绝 %s 节点输出映射规范化后的重名', (kind) => {
    const { canvas, business } = linearDraft();
    canvas.nodes.push({ id: 'control', kind, label: 'Control', position: { x: 0, y: 80 } });
    const outputMappings = [{ name: 'a-b', value: 'x' }, { name: 'a_b', value: 'y' }];
    business.nodes.control = kind === 'loop'
      ? { kind, mode: 'collection', collection: '${workflow.input.items}', maxIterations: 2, outputMappings }
      : kind === 'join'
        ? { kind, outputMappings }
        : { kind, branches: [{
            id: 'branch', label: '分支', outputMappings,
            rule: { combinator: 'all', conditions: [{ left: { kind: 'literal', value: 'x' }, operator: 'isNotEmpty' }] },
          }] };
    expect(() => compileWorkflowDraft({ workflowId: 'demo', version: 1, canvas, business }))
      .toThrow(/控制节点变量物理键冲突/);
  });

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
        { id: 'summary', kind: 'agent', label: '汇总', position: { x: 400, y: 0 } },
        { id: 'end', kind: 'end', label: 'End', position: { x: 500, y: 0 } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'parallel_1' },
        { id: 'e2', source: 'parallel_1', target: 'agent_a', sourceHandle: 'a' },
        { id: 'e3', source: 'parallel_1', target: 'agent_b', sourceHandle: 'b' },
        { id: 'e4', source: 'agent_a', target: 'join_1' },
        { id: 'e5', source: 'agent_b', target: 'join_1' },
        { id: 'e6', source: 'join_1', target: 'summary' },
        { id: 'e7', source: 'summary', target: 'end' },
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
          outputSchema: [{ name: 'result', type: 'string' }],
        },
        agent_b: {
          kind: 'agent',
          agentCode: 'review-agent',
          instruction: 'B ${workflow.input.topic}',
        },
        join_1: {
          kind: 'join',
          waitFor: 'all',
          outputMappings: [{ name: 'joined', value: '${agent_a.output.result}' }],
        },
        summary: {
          kind: 'agent',
          agentCode: 'summary-agent',
          instruction: '总结 ${join_1.output.joined}',
          outputSchema: [{ name: 'result', type: 'string' }],
        },
        end: { kind: 'end', outputs: [{ name: 'result', value: '${summary.output.result}' }] },
      },
    };
    const compiled = compileWorkflowDraft({ workflowId: 'demo', version: 1, canvas, business });
    expect(compiled.workflowDef.tasks).toHaveLength(4);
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
    expect(
      (compiled.workflowDef.tasks[3].inputParameters as Record<string, unknown>).upstreamHandoff,
    ).toMatchObject({
      join_1: {
        output: { joined: '${workflow.variables.join_out_join_1_joined}' },
      },
    });

    business.nodes.join_1 = { kind: 'join', waitFor: 'all' };
    business.nodes.summary = { kind: 'agent', agentCode: 'summary-agent', instruction: '总结', outputSchema: [{ name: 'result', type: 'string' }] };
    const raw = compileWorkflowDraft({ workflowId: 'demo', version: 1, canvas, business });
    expect(raw.workflowDef.tasks[2].inputParameters).toMatchObject({
      upstreamHandoff: { join_1: { output: '${join_1.output}' } },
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

  it('多 Agent 动态条件循环编译为原生 SET_VARIABLE + DO_WHILE(INLINE + SET_VARIABLE) + SWITCH(TERMINATE)', () => {
    const canvas: EditorCanvasDocument = {
      nodes: [
        { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
        { id: 'loop_review', kind: 'loop', label: '计算与审核循环', position: { x: 100, y: 0 } },
        { id: 'calc_agent', kind: 'agent', label: '计算 Agent', position: { x: 180, y: 0 }, parentId: 'loop_review' },
        { id: 'review_agent', kind: 'agent', label: '审核 Agent', position: { x: 260, y: 0 }, parentId: 'loop_review' },
        { id: 'notify_agent', kind: 'agent', label: '审批通知 Agent', position: { x: 360, y: 0 } },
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
          inputSchema: [
            { name: 'basePrice', type: 'number', required: true },
            { name: 'minMargin', type: 'number', required: true },
          ],
        },
        loop_review: {
          kind: 'loop',
          mode: 'condition',
          maxIterations: 3,
          onMaxIterationsExceeded: 'fail',
          variables: [
            {
              name: 'prevResult',
              label: '上轮计算结果',
              type: 'string',
              initialValue: '',
              updateValue: '${calc_agent.output.planSummary}',
            },
            {
              name: 'reviewFeedback',
              label: '审核反馈意见',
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
              label: '最终报价',
              type: 'number',
              value: '${calc_agent.output.finalAmount}',
            },
            {
              name: 'reviewSummary',
              label: '审核意见',
              type: 'string',
              value: '${review_agent.output.feedback}',
            },
          ],
        },
        calc_agent: {
          kind: 'agent',
          agentCode: 'pricing-calc',
          instruction: '根据原价 ${workflow.input.basePrice}、上轮结果 ${loop_review.vars.prevResult} 与审核意见 ${loop_review.vars.reviewFeedback} 计算报价',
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
          instruction: '审核报价 ${calc_agent.output.finalAmount}（摘要 ${calc_agent.output.planSummary}）是否满足最低毛利率 ${workflow.input.minMargin}',
          inputs: {
            finalAmount: '${calc_agent.output.finalAmount}',
            minMargin: '${workflow.input.minMargin}',
          },
          outputSchema: [
            { name: 'approved', type: 'boolean', required: true },
            { name: 'feedback', type: 'string', required: true },
          ],
        },
        notify_agent: {
          kind: 'agent',
          agentCode: 'approval-notifier',
          instruction: '发送最终报价 ${loop_review.output.finalAmount}（${loop_review.output.reviewSummary}）至审批流',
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

    const compiled = compileWorkflowDraft({ workflowId: 'quote-loop', version: 1, canvas, business });
    // 1. SET_VARIABLE init -> 2. DO_WHILE -> 3. SWITCH max_guard -> 4. notify_agent
    expect(compiled.workflowDef.tasks).toHaveLength(4);
    expect(compiled.workflowDef.tasks[0]).toMatchObject({
      taskReferenceName: 'loop_init_loop_review',
      type: 'SET_VARIABLE',
      inputParameters: {
        loop_loop_review_prevResult: '',
        loop_loop_review_reviewFeedback: '',
        loop_out_loop_review_finalAmount: null,
        loop_out_loop_review_reviewSummary: null,
        loop_exit_met_loop_review: false,
      },
    });

    const doWhile = compiled.workflowDef.tasks[1] as Record<string, unknown>;
    expect(doWhile.type).toBe('DO_WHILE');
    expect(String(doWhile.loopCondition)).toContain("$.loop_review['iteration'] >= 3");
    expect(String(doWhile.loopCondition)).toContain("$.loop_eval_loop_review['result']['exitMet']");
    const loopOver = doWhile.loopOver as Array<Record<string, unknown>>;
    expect(loopOver.map((t) => t.taskReferenceName)).toEqual([
      'calc_agent',
      'review_agent',
      'loop_eval_loop_review',
      'loop_update_loop_review',
    ]);
    // 跨轮变量引用被重写为原生 workflow.variables
    expect((loopOver[0].inputParameters as Record<string, unknown>).inputs).toEqual({
      basePrice: '${workflow.input.basePrice}',
      prevResult: '${workflow.variables.loop_loop_review_prevResult}',
      reviewFeedback: '${workflow.variables.loop_loop_review_reviewFeedback}',
    });
    expect(loopOver[2]).toMatchObject({
      type: 'INLINE',
      taskReferenceName: 'loop_eval_loop_review',
      inputParameters: expect.objectContaining({
        evaluatorType: 'graaljs',
        p0: '${review_agent.output.approved}',
      }),
    });
    expect(loopOver[3]).toMatchObject({
      type: 'SET_VARIABLE',
      taskReferenceName: 'loop_update_loop_review',
      inputParameters: {
        loop_loop_review_prevResult: '${calc_agent.output.planSummary}',
        loop_loop_review_reviewFeedback: '${review_agent.output.feedback}',
        loop_out_loop_review_finalAmount: '${calc_agent.output.finalAmount}',
        loop_out_loop_review_reviewSummary: '${review_agent.output.feedback}',
        loop_exit_met_loop_review: '${loop_eval_loop_review.output.result.exitMet}',
      },
    });

    // 超限守卫 SWITCH + TERMINATE(FAILED)
    expect(compiled.workflowDef.tasks[2]).toMatchObject({
      taskReferenceName: 'loop_guard_loop_review',
      type: 'SWITCH',
      inputParameters: {
        exitMet: '${workflow.variables.loop_exit_met_loop_review}',
      },
      decisionCases: {
        passed: [],
        exceeded: [
          expect.objectContaining({
            type: 'TERMINATE',
            taskReferenceName: 'loop_exceeded_loop_review',
            inputParameters: expect.objectContaining({ terminationStatus: 'FAILED' }),
          }),
        ],
      },
    });

    // 下游节点与最终输出正确引用映射后的循环输出变量
    expect((compiled.workflowDef.tasks[3].inputParameters as Record<string, unknown>).instruction).toContain(
      '${workflow.variables.loop_out_loop_review_finalAmount}',
    );
    expect(compiled.workflowDef.outputParameters).toEqual({
      finalAmount: '${workflow.variables.loop_out_loop_review_finalAmount}',
      notice: '${notify_agent.output.notice}',
    });

    // 显式选择 continue 时不生成 TERMINATE 守卫
    const loopCfg = business.nodes.loop_review;
    if (loopCfg.kind === 'loop') {
      loopCfg.onMaxIterationsExceeded = 'continue';
    }
    const continueCompiled = compileWorkflowDraft({ workflowId: 'quote-loop', version: 2, canvas, business });
    expect(continueCompiled.workflowDef.tasks.map((t) => t.taskReferenceName)).toEqual([
      'loop_init_loop_review',
      'loop_review',
      'notify_agent',
    ]);
  });

  it('Parallel/Join 输出映射与 Condition 分支输出归一化均编译为 Conductor 原生 SET_VARIABLE', () => {
    const canvas: EditorCanvasDocument = {
      nodes: [
        { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
        { id: 'fork_1', kind: 'parallel', label: '并行分析', position: { x: 100, y: 0 } },
        { id: 'branch_a', kind: 'agent', label: '财务分析', position: { x: 200, y: -60 } },
        { id: 'branch_b', kind: 'agent', label: '法务审查', position: { x: 200, y: 60 } },
        { id: 'join_1', kind: 'join', label: '汇聚结果', position: { x: 300, y: 0 } },
        { id: 'cond_1', kind: 'condition', label: '风险分流', position: { x: 400, y: 0 } },
        { id: 'fast_agent', kind: 'agent', label: '快速通过', position: { x: 500, y: -60 } },
        { id: 'deep_agent', kind: 'agent', label: '深度复核', position: { x: 500, y: 60 } },
        { id: 'summary_agent', kind: 'agent', label: '汇总报告', position: { x: 620, y: 0 } },
        { id: 'end', kind: 'end', label: '结束', position: { x: 740, y: 0 } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'fork_1' },
        { id: 'e2', source: 'fork_1', target: 'branch_a', sourceHandle: 'a' },
        { id: 'e3', source: 'fork_1', target: 'branch_b', sourceHandle: 'b' },
        { id: 'e4', source: 'branch_a', target: 'join_1' },
        { id: 'e5', source: 'branch_b', target: 'join_1' },
        { id: 'e6', source: 'join_1', target: 'cond_1' },
        { id: 'e7', source: 'cond_1', target: 'fast_agent', sourceHandle: 'low' },
        { id: 'e8', source: 'cond_1', target: 'deep_agent', sourceHandle: 'high' },
        { id: 'e9', source: 'fast_agent', target: 'summary_agent' },
        { id: 'e10', source: 'deep_agent', target: 'summary_agent' },
        { id: 'e11', source: 'summary_agent', target: 'end' },
      ],
    };
    const business: WorkbenchBusinessConfig = {
      nodes: {
        start: { kind: 'start', inputSchema: [{ name: 'amount', type: 'number', required: true }] },
        fork_1: { kind: 'parallel' },
        branch_a: {
          kind: 'agent',
          agentCode: 'finance-agent',
          instruction: '分析金额 ${workflow.input.amount}',
          session: 'run',
          outputSchema: [{ name: 'financeNote', type: 'string', required: true }],
        },
        branch_b: {
          kind: 'agent',
          agentCode: 'legal-agent',
          instruction: '法务审查 ${workflow.input.amount}',
          outputSchema: [{ name: 'riskLevel', type: 'string', required: true }],
        },
        join_1: {
          kind: 'join',
          waitFor: 'all',
          outputMappings: [
            { name: 'financeNote', label: '财务结论', type: 'string', value: '${branch_a.output.financeNote}' },
            { name: 'riskLevel', label: '风险等级', type: 'string', value: '${branch_b.output.riskLevel}' },
          ],
        },
        cond_1: {
          kind: 'condition',
          defaultBranchId: 'high',
          branches: [
            {
              id: 'low',
              label: '低风险',
              rule: {
                combinator: 'all',
                conditions: [
                  { left: { kind: 'nodeOutput', nodeId: 'join_1', path: ['riskLevel'] }, operator: 'eq', right: { kind: 'literal', value: 'low' } },
                ],
              },
              outputMappings: [
                { name: 'decisionNote', label: '分流结论', type: 'string', value: '${fast_agent.output.conclusion}' },
              ],
            },
            {
              id: 'high',
              label: '高风险默认',
              rule: {
                combinator: 'any',
                conditions: [{ left: { kind: 'literal', value: '' }, operator: 'isNotEmpty' }],
              },
              outputMappings: [
                { name: 'decisionNote', label: '分流结论', type: 'string', value: '${deep_agent.output.auditReport}' },
              ],
            },
          ],
        },
        fast_agent: {
          kind: 'agent',
          agentCode: 'fast-agent',
          instruction: '快速结论 ${join_1.output.financeNote}',
          outputSchema: [{ name: 'conclusion', type: 'string', required: true }],
        },
        deep_agent: {
          kind: 'agent',
          agentCode: 'deep-agent',
          instruction: '深度复核 ${join_1.output.financeNote}',
          outputSchema: [{ name: 'auditReport', type: 'string', required: true }],
        },
        summary_agent: {
          kind: 'agent',
          agentCode: 'summary-agent',
          instruction: '综合财务(${join_1.output.financeNote})与分流结论(${cond_1.output.decisionNote})',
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

    const compiled = compileWorkflowDraft({ workflowId: 'parallel-cond', version: 1, canvas, business });
    expect(compiled.workflowDef.tasks.map((t) => t.taskReferenceName)).toEqual([
      'fork_1',
      'join_1',
      'join_1__merge_outputs',
      'cond_1',
      'summary_agent',
    ]);
    // Join SET_VARIABLE 映射真实分支输出
    expect(compiled.workflowDef.tasks[2]).toMatchObject({
      type: 'SET_VARIABLE',
      inputParameters: {
        join_out_join_1_financeNote: '${branch_a.output.financeNote}',
        join_out_join_1_riskLevel: '${branch_b.output.riskLevel}',
      },
    });
    // Agent session 透传
    const forkTasks = (compiled.workflowDef.tasks[0] as Record<string, unknown>).forkTasks as Array<Array<Record<string, unknown>>>;
    expect((forkTasks[0][0].inputParameters as Record<string, unknown>).session).toBe('run');
    // Condition 分支末尾包含输出归一化 SET_VARIABLE
    const switchTask = compiled.workflowDef.tasks[3] as Record<string, unknown>;
    expect((switchTask.inputParameters as Record<string, unknown>).p0).toBe('${workflow.variables.join_out_join_1_riskLevel}');
    const lowBranch = (switchTask.decisionCases as Record<string, Array<Record<string, unknown>>>).low;
    expect(lowBranch.map((t) => t.taskReferenceName)).toEqual(['fast_agent', 'cond_1__low__outputs']);
    expect(lowBranch[1]).toMatchObject({
      type: 'SET_VARIABLE',
      inputParameters: { cond_out_cond_1_decisionNote: '${fast_agent.output.conclusion}' },
    });
    // 下游汇总与 End 正确引用归一化后的 workflow.variables
    expect((compiled.workflowDef.tasks[4].inputParameters as Record<string, unknown>).instruction).toContain(
      '${workflow.variables.cond_out_cond_1_decisionNote}',
    );
    expect(compiled.workflowDef.outputParameters).toEqual({
      decisionNote: '${workflow.variables.cond_out_cond_1_decisionNote}',
      report: '${summary_agent.output.report}',
    });
  });

  it('Agent 自动接收上游成果与指定输入正交编译', () => {
    const canvas: EditorCanvasDocument = {
      nodes: [
        { id: 'start', kind: 'start', label: 'Start', position: { x: 0, y: 0 } },
        { id: 'agent_a', kind: 'agent', label: '计算助手', position: { x: 100, y: 0 } },
        { id: 'agent_b', kind: 'agent', label: '审核助手', position: { x: 200, y: 0 } },
        { id: 'agent_c', kind: 'agent', label: '独立助手', position: { x: 300, y: 0 } },
        { id: 'end', kind: 'end', label: 'End', position: { x: 400, y: 0 } },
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
          inputSchema: [{ name: 'rule', type: 'string', required: true }],
        },
        agent_a: {
          kind: 'agent',
          agentCode: 'calc-agent',
          instruction: '计算',
        },
        agent_b: {
          kind: 'agent',
          agentCode: 'review-agent',
          instruction: '审核',
          inputs: { rule: '${workflow.input.rule}' },
        },
        agent_c: {
          kind: 'agent',
          agentCode: 'isolated-agent',
          instruction: '独立处理',
          inheritUpstream: false,
          inputs: { rule: '${workflow.input.rule}' },
        },
        end: { kind: 'end', outputs: [] },
      },
    };
    const compiled = compileWorkflowDraft({ workflowId: 'demo', version: 1, canvas, business });
    const [taskA, taskB, taskC] = compiled.workflowDef.tasks as Array<{
      inputParameters: Record<string, unknown>;
    }>;

    // 紧接 start 的节点不生成 upstreamHandoff
    expect(taskA.inputParameters.inheritUpstream).toBe(true);
    expect(taskA.inputParameters.upstreamHandoff).toEqual({});

    // 默认开启 inheritUpstream 且与显式 inputs 分离
    expect(taskB.inputParameters.inheritUpstream).toBe(true);
    expect(taskB.inputParameters.upstreamHandoff).toEqual({
      agent_a: {
        nodeId: 'agent_a',
        label: '计算助手',
        kind: 'agent',
        output: '${agent_a.output}',
      },
    });
    expect(taskB.inputParameters.inputs).toEqual({ rule: '${workflow.input.rule}' });

    // 关闭 inheritUpstream 后不接收上游成果，仅保留 inputs
    expect(taskC.inputParameters.inheritUpstream).toBe(false);
    expect(taskC.inputParameters.upstreamHandoff).toEqual({});
    expect(taskC.inputParameters.inputs).toEqual({ rule: '${workflow.input.rule}' });
  });

  it('getAgentHandoffSources 返回直接自动交接节点并忽略控制节点', () => {
    const canvas: EditorCanvasDocument = {
      nodes: [
        { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
        { id: 'join', kind: 'join', label: '汇聚', position: { x: 1, y: 0 } },
        { id: 'agent', kind: 'agent', label: '后续 Agent', position: { x: 2, y: 0 } },
        { id: 'end', kind: 'end', label: '结束', position: { x: 3, y: 0 } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'agent' },
        { id: 'e2', source: 'join', target: 'agent' },
      ],
    };
    const business: WorkbenchBusinessConfig = {
      nodes: {
        start: { kind: 'start', inputSchema: [] },
        join: { kind: 'join', waitFor: 'all' },
        agent: { kind: 'agent', agentCode: 'a', instruction: '处理' },
        end: { kind: 'end', outputs: [] },
      },
    };
    expect(getAgentHandoffSources({ canvas, business }, 'agent').map((node) => node.id)).toEqual(['join']);
    business.nodes.agent = {
      kind: 'agent',
      agentCode: 'a',
      instruction: '处理',
      inheritUpstream: false,
    };
    expect(getAgentHandoffSources({ canvas, business }, 'agent')).toEqual([]);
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
