import { describe, expect, it } from 'vitest';
import type { EditorCanvasDocument } from './canvas';
import type { WorkbenchBusinessConfig } from './business';
import { computeVariableVisibility, getLoopBodyVariables } from './visibility';

function tokensFor(
  canvas: EditorCanvasDocument,
  business: WorkbenchBusinessConfig,
  nodeId: string,
): string[] {
  return (computeVariableVisibility(canvas, business)[nodeId] ?? []).map((v) => v.token);
}

const startConfig = {
  kind: 'start' as const,
  inputSchema: [{ name: 'amount', type: 'number' as const, required: true }],
};

describe('computeVariableVisibility', () => {
  it('条件分支之间互相隔离，汇聚后只保留必经路径变量', () => {
    const canvas: EditorCanvasDocument = {
      nodes: [
        { id: 'start', kind: 'start', label: 'Start', position: { x: 0, y: 0 } },
        { id: 'cond', kind: 'condition', label: '条件', position: { x: 100, y: 0 } },
        { id: 'branch_a', kind: 'agent', label: '高分支', position: { x: 200, y: -80 } },
        { id: 'branch_b', kind: 'agent', label: '低分支', position: { x: 200, y: 80 } },
        { id: 'after', kind: 'agent', label: '汇聚后', position: { x: 300, y: 0 } },
        { id: 'end', kind: 'end', label: 'End', position: { x: 400, y: 0 } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'cond' },
        { id: 'e2', source: 'cond', target: 'branch_a', sourceHandle: 'high' },
        { id: 'e3', source: 'cond', target: 'branch_b', sourceHandle: 'low' },
        { id: 'e4', source: 'branch_a', target: 'after' },
        { id: 'e5', source: 'branch_b', target: 'after' },
        { id: 'e6', source: 'after', target: 'end' },
      ],
    };
    const business: WorkbenchBusinessConfig = {
      nodes: {
        start: startConfig,
        cond: {
          kind: 'condition',
          branches: [
            {
              id: 'high',
              label: '高',
              rule: {
                combinator: 'all',
                conditions: [
                  { left: { kind: 'workflowInput', path: ['amount'] }, operator: 'gt', right: { kind: 'literal', value: 100 } },
                ],
              },
            },
            {
              id: 'low',
              label: '低',
              rule: {
                combinator: 'all',
                conditions: [
                  { left: { kind: 'workflowInput', path: ['amount'] }, operator: 'lte', right: { kind: 'literal', value: 100 } },
                ],
              },
            },
          ],
        },
        branch_a: { kind: 'agent', agentCode: 'a', instruction: 'a', outputSchema: [{ name: 'result', type: 'string' }] },
        branch_b: { kind: 'agent', agentCode: 'b', instruction: 'b', outputSchema: [{ name: 'result', type: 'string' }] },
        after: { kind: 'agent', agentCode: 'c', instruction: 'c' },
        end: { kind: 'end', outputs: [] },
      },
    };

    expect(tokensFor(canvas, business, 'branch_a')).toContain('${workflow.input.amount}');
    expect(tokensFor(canvas, business, 'branch_a')).not.toContain('${branch_b.output.result}');
    expect(tokensFor(canvas, business, 'branch_b')).not.toContain('${branch_a.output.result}');
    // 汇聚点不能看到任一分支内部输出
    expect(tokensFor(canvas, business, 'after')).not.toContain('${branch_a.output.result}');
    expect(tokensFor(canvas, business, 'after')).not.toContain('${branch_b.output.result}');
    expect(tokensFor(canvas, business, 'after')).toContain('${workflow.input.amount}');
  });

  it('并行分支互相隔离，Join 之前的分支输出不泄漏到汇聚之后', () => {
    const canvas: EditorCanvasDocument = {
      nodes: [
        { id: 'start', kind: 'start', label: 'Start', position: { x: 0, y: 0 } },
        { id: 'fork', kind: 'parallel', label: '并行', position: { x: 100, y: 0 } },
        { id: 'p_a', kind: 'agent', label: '分支 A', position: { x: 200, y: -80 } },
        { id: 'p_b', kind: 'agent', label: '分支 B', position: { x: 200, y: 80 } },
        { id: 'join', kind: 'join', label: '汇聚', position: { x: 300, y: 0 } },
        { id: 'after', kind: 'agent', label: '汇聚后', position: { x: 400, y: 0 } },
        { id: 'end', kind: 'end', label: 'End', position: { x: 500, y: 0 } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'fork' },
        { id: 'e2', source: 'fork', target: 'p_a', sourceHandle: 'a' },
        { id: 'e3', source: 'fork', target: 'p_b', sourceHandle: 'b' },
        { id: 'e4', source: 'p_a', target: 'join' },
        { id: 'e5', source: 'p_b', target: 'join' },
        { id: 'e6', source: 'join', target: 'after' },
        { id: 'e7', source: 'after', target: 'end' },
      ],
    };
    const business: WorkbenchBusinessConfig = {
      nodes: {
        start: startConfig,
        fork: { kind: 'parallel' },
        p_a: { kind: 'agent', agentCode: 'a', instruction: 'a', outputSchema: [{ name: 'a_out', type: 'string' }] },
        p_b: { kind: 'agent', agentCode: 'b', instruction: 'b', outputSchema: [{ name: 'b_out', type: 'string' }] },
        join: { kind: 'join', waitFor: 'all', outputSchema: [{ name: 'merged', type: 'string' }] },
        after: { kind: 'agent', agentCode: 'c', instruction: 'c' },
        end: { kind: 'end', outputs: [] },
      },
    };

    expect(tokensFor(canvas, business, 'p_a')).not.toContain('${p_b.output.b_out}');
    expect(tokensFor(canvas, business, 'join')).not.toContain('${p_a.output.a_out}');
    expect(tokensFor(canvas, business, 'after')).not.toContain('${p_a.output.a_out}');
    expect(tokensFor(canvas, business, 'after')).not.toContain('${p_b.output.b_out}');
    // 只有 Join 节点自己声明的汇聚输出在汇聚后可见
    expect(tokensFor(canvas, business, 'after')).toContain('${join.output.merged}');
    expect(tokensFor(canvas, business, 'after')).toContain('${workflow.input.amount}');
  });

  it('循环体可见 loopItem/loopIndex 与外部必经变量，循环外不可见体内节点输出', () => {
    const canvas: EditorCanvasDocument = {
      nodes: [
        { id: 'start', kind: 'start', label: 'Start', position: { x: 0, y: 0 } },
        { id: 'loop_it', kind: 'loop', label: '遍历', position: { x: 100, y: 0 } },
        { id: 'body_task', kind: 'agent', label: '处理', position: { x: 200, y: 0 }, parentId: 'loop_it' },
        { id: 'after', kind: 'agent', label: '汇总', position: { x: 300, y: 0 } },
        { id: 'end', kind: 'end', label: 'End', position: { x: 400, y: 0 } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'loop_it' },
        { id: 'e2', source: 'loop_it', target: 'body_task' },
        { id: 'e3', source: 'body_task', target: 'loop_it' },
        { id: 'e4', source: 'loop_it', target: 'after' },
        { id: 'e5', source: 'after', target: 'end' },
      ],
    };
    const business: WorkbenchBusinessConfig = {
      nodes: {
        start: startConfig,
        loop_it: {
          kind: 'loop',
          mode: 'collection',
          collection: '${workflow.input.items}',
          maxIterations: 10,
          outputSchema: [{ name: 'results', type: 'array', itemType: 'string' }],
        },
        body_task: { kind: 'agent', agentCode: 'body', instruction: 'body', outputSchema: [{ name: 'out', type: 'string' }] },
        after: { kind: 'agent', agentCode: 'after', instruction: 'after' },
        end: { kind: 'end', outputs: [] },
      },
    };

    const bodyTokens = tokensFor(canvas, business, 'body_task');
    expect(bodyTokens).toContain('${loop_it.output.loopItem}');
    expect(bodyTokens).toContain('${loop_it.output.loopIndex}');
    expect(bodyTokens).toContain('${workflow.input.amount}');
    // 循环体不能引用 Loop 节点自身输出
    expect(bodyTokens).not.toContain('${loop_it.output.results}');

    const afterTokens = tokensFor(canvas, business, 'after');
    expect(afterTokens).not.toContain('${body_task.output.out}');
    expect(afterTokens).not.toContain('${loop_it.output.loopItem}');
    expect(afterTokens).toContain('${loop_it.output.results}');
  });

  it('多 Agent 循环支持本轮顺序引用、跨轮循环变量、体内退出条件可见与映射输出透出', () => {
    const canvas: EditorCanvasDocument = {
      nodes: [
        { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
        { id: 'loop_1', kind: 'loop', label: '计算与审核循环', position: { x: 100, y: 0 } },
        { id: 'calc_agent', kind: 'agent', label: '计算 Agent', position: { x: 180, y: 0 }, parentId: 'loop_1' },
        { id: 'review_agent', kind: 'agent', label: '审核 Agent', position: { x: 260, y: 0 }, parentId: 'loop_1' },
        { id: 'after', kind: 'agent', label: '后续节点', position: { x: 360, y: 0 } },
        { id: 'end', kind: 'end', label: '结束', position: { x: 460, y: 0 } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'loop_1' },
        { id: 'e2', source: 'loop_1', target: 'calc_agent', sourceHandle: 'body' },
        { id: 'e3', source: 'calc_agent', target: 'review_agent' },
        { id: 'e4', source: 'review_agent', target: 'loop_1' },
        { id: 'e5', source: 'loop_1', target: 'after', sourceHandle: 'next' },
        { id: 'e6', source: 'after', target: 'end' },
      ],
    };
    const business: WorkbenchBusinessConfig = {
      nodes: {
        start: startConfig,
        loop_1: {
          kind: 'loop',
          mode: 'condition',
          maxIterations: 3,
          variables: [
            { name: 'feedback', label: '审核意见', type: 'string', initialValue: '', updateValue: '${review_agent.output.feedback}' },
          ],
          outputMappings: [
            { name: 'finalScore', label: '最终得分', type: 'number', value: '${calc_agent.output.score}' },
          ],
        },
        calc_agent: {
          kind: 'agent',
          agentCode: 'calc',
          instruction: 'calc',
          outputSchema: [{ name: 'score', type: 'number' }],
        },
        review_agent: {
          kind: 'agent',
          agentCode: 'review',
          instruction: 'review',
          outputSchema: [
            { name: 'approved', type: 'boolean' },
            { name: 'feedback', type: 'string' },
          ],
        },
        after: { kind: 'agent', agentCode: 'after', instruction: 'after' },
        end: { kind: 'end', outputs: [] },
      },
    };

    const calcTokens = tokensFor(canvas, business, 'calc_agent');
    expect(calcTokens).toContain('${loop_1.vars.feedback}');
    expect(calcTokens).toContain('${workflow.input.amount}');
    expect(calcTokens).not.toContain('${review_agent.output.approved}');

    const reviewTokens = tokensFor(canvas, business, 'review_agent');
    expect(reviewTokens).toContain('${calc_agent.output.score}');
    expect(reviewTokens).toContain('${loop_1.vars.feedback}');

    const loopBodyTokens = getLoopBodyVariables(canvas, business, 'loop_1').map((v) => v.token);
    expect(loopBodyTokens).toContain('${calc_agent.output.score}');
    expect(loopBodyTokens).toContain('${review_agent.output.approved}');
    expect(loopBodyTokens).toContain('${review_agent.output.feedback}');
    expect(loopBodyTokens).toContain('${loop_1.vars.feedback}');
    expect(loopBodyTokens).toContain('${workflow.input.amount}');

    const afterTokens = tokensFor(canvas, business, 'after');
    expect(afterTokens).toContain('${loop_1.output.finalScore}');
    expect(afterTokens).not.toContain('${loop_1.vars.feedback}');
    expect(afterTokens).not.toContain('${calc_agent.output.score}');
    expect(afterTokens).not.toContain('${review_agent.output.approved}');
  });
});
