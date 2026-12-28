import { describe, expect, it } from 'vitest';
import {
  applyBlueprintPatch,
  blueprintToCanvasAndBusiness,
  canvasAndBusinessToBlueprint,
  validateWorkflowDraft,
} from './index.js';

describe('WorkflowBlueprint & auto-layout', () => {
  it('线性蓝图可省略起止节点与连线，自动串连、自动排版并直接通过校验', () => {
    const { canvas, business } = blueprintToCanvasAndBusiness({
      name: '线性日报生成',
      nodes: [
        {
          id: 'collect',
          kind: 'agent',
          label: '采集数据',
          agentCode: 'collector',
          instruction: '从 Studio 获取本周数据',
          outputSchema: [{ name: 'summary', type: 'string', required: true }],
        },
        {
          id: 'report',
          kind: 'agent',
          label: '撰写日报',
          agentCode: 'writer',
          instruction: '基于 ${collect.output.summary} 生成日报',
          outputSchema: [{ name: 'doc', type: 'string', required: true }],
        },
      ],
      end: {
        outputs: [{ name: 'doc', value: '${report.output.doc}' }],
      },
    });

    expect(canvas.nodes.map((n) => n.id)).toEqual(['start', 'collect', 'report', 'end']);
    expect(canvas.edges.map((e) => `${e.source}->${e.target}`)).toEqual([
      'start->collect',
      'collect->report',
      'report->end',
    ]);
    // 横向严格递增，无坐标重叠
    const xs = canvas.nodes.map((n) => n.position.x);
    expect(xs[0]).toBeLessThan(xs[1]);
    expect(xs[1]).toBeLessThan(xs[2]);
    expect(xs[2]).toBeLessThan(xs[3]);

    const validation = validateWorkflowDraft({
      workflowId: 'wf-test-1',
      canvas,
      business,
    });
    expect(validation.valid).toBe(true);
  });

  it('Loop 内嵌 body 语法糖自动展开 parentId、body/next handle 与回边', () => {
    const { canvas, business } = blueprintToCanvasAndBusiness({
      name: '核验循环闭环',
      nodes: [
        {
          id: 'verify_loop',
          kind: 'loop',
          label: '采集与核验',
          mode: 'condition',
          maxIterations: 3,
          variables: [
            {
              name: 'feedback',
              type: 'string',
              initialValue: '',
              updateValue: '${verify.output.feedback}',
            },
          ],
          exitCondition: {
            combinator: 'all',
            conditions: [
              {
                left: { kind: 'nodeOutput', nodeId: 'verify', path: ['passed'] },
                operator: 'eq',
                right: { kind: 'literal', value: true },
              },
            ],
          },
          outputMappings: [
            { name: 'finalSummary', value: '${collect.output.summary}' },
          ],
          body: {
            nodes: [
              {
                id: 'collect',
                kind: 'agent',
                label: '采集',
                agentCode: 'collector',
                instruction: '结合 ${verify_loop.vars.feedback} 采集',
                outputSchema: [{ name: 'summary', type: 'string', required: true }],
              },
              {
                id: 'verify',
                kind: 'agent',
                label: '核验',
                agentCode: 'verifier',
                instruction: '核验 ${collect.output.summary}',
                outputSchema: [
                  { name: 'passed', type: 'boolean', required: true },
                  { name: 'feedback', type: 'string', required: true },
                ],
              },
            ],
          },
        },
      ],
      end: {
        outputs: [{ name: 'summary', value: '${verify_loop.output.finalSummary}' }],
      },
    });

    const collectNode = canvas.nodes.find((n) => n.id === 'collect');
    const verifyNode = canvas.nodes.find((n) => n.id === 'verify');
    expect(collectNode?.parentId).toBe('verify_loop');
    expect(verifyNode?.parentId).toBe('verify_loop');

    expect(canvas.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: 'verify_loop', target: 'collect', sourceHandle: 'body' }),
        expect.objectContaining({ source: 'collect', target: 'verify' }),
        expect.objectContaining({ source: 'verify', target: 'verify_loop' }),
        expect.objectContaining({ source: 'verify_loop', target: 'end', sourceHandle: 'next' }),
      ]),
    );

    const validation = validateWorkflowDraft({
      workflowId: 'wf-loop-1',
      canvas,
      business,
    });
    expect(validation.valid).toBe(true);
  });

  it('canvasAndBusinessToBlueprint 与 applyBlueprintPatch 支持无坐标往返与局部增删改缝合', () => {
    const initial = blueprintToCanvasAndBusiness({
      name: '初始流程',
      nodes: [
        {
          id: 'step_a',
          kind: 'agent',
          label: '步骤 A',
          agentCode: 'a',
          instruction: '执行 A',
        },
      ],
    });

    const bp = canvasAndBusinessToBlueprint({
      name: '初始流程',
      canvas: initial.canvas,
      business: initial.business,
    });
    expect(bp.nodes).toHaveLength(1);
    expect('position' in bp.nodes[0]).toBe(false);

    const patched = applyBlueprintPatch(bp, [
      { op: 'rename', name: '改名后流程' },
      {
        op: 'add_node',
        afterNodeId: 'step_a',
        node: {
          id: 'step_b',
          kind: 'agent',
          label: '步骤 B',
          agentCode: 'b',
          instruction: '执行 B',
        },
      },
      {
        op: 'update_node',
        nodeId: 'step_a',
        patch: { instruction: '更新后的 A 指令' },
      },
    ]);

    expect(patched.name).toBe('改名后流程');
    expect(patched.nodes.map((n) => n.id)).toEqual(['step_a', 'step_b']);
    expect(patched.edges).toEqual(
      expect.arrayContaining([
        { from: 'start', to: 'step_a' },
        { from: 'step_a', to: 'step_b' },
        { from: 'step_b', to: 'end' },
      ]),
    );

    const removed = applyBlueprintPatch(patched, [
      { op: 'remove_node', nodeId: 'step_b', reconnectBridge: true },
    ]);
    expect(removed.nodes.map((n) => n.id)).toEqual(['step_a']);
    expect(removed.edges).toEqual(
      expect.arrayContaining([
        { from: 'start', to: 'step_a' },
        { from: 'step_a', to: 'end' },
      ]),
    );
  });

  it('set_start 仅修改 label 时保留原 inputSchema，且 preserveLayout 100% 保留既有节点坐标', () => {
    const base = blueprintToCanvasAndBusiness({
      name: '布局保真测试',
      start: {
        inputSchema: [{ name: 'orderId', label: '订单号', type: 'string', required: true }],
      },
      nodes: [
        {
          id: 'step_a',
          kind: 'agent',
          label: '步骤 A',
          agentCode: 'a',
          instruction: '处理 ${workflow.input.orderId}',
        },
      ],
    });

    // 模拟用户手工拖拽后的自定义坐标
    const customCanvas = {
      ...base.canvas,
      nodes: base.canvas.nodes.map((n, idx) => ({
        ...n,
        position: { x: 100 + idx * 420, y: 260 + idx * 15 },
      })),
    };

    const bp = canvasAndBusinessToBlueprint({
      name: base.name,
      canvas: customCanvas,
      business: base.business,
    });
    const patched = applyBlueprintPatch(bp, [
      { op: 'set_start', start: { label: '订单启动' } },
      {
        op: 'add_node',
        afterNodeId: 'step_a',
        node: {
          id: 'step_b',
          kind: 'agent',
          label: '步骤 B',
          agentCode: 'b',
          instruction: '复核 ${workflow.input.orderId}',
        },
      },
    ]);

    expect(patched.start?.inputSchema).toHaveLength(1);
    expect(patched.start?.inputSchema?.[0]?.name).toBe('orderId');

    const preserved = blueprintToCanvasAndBusiness(patched, {
      existingCanvas: customCanvas,
      preserveLayout: true,
    });

    for (const oldNode of customCanvas.nodes) {
      const nextNode = preserved.canvas.nodes.find((n) => n.id === oldNode.id);
      expect(nextNode?.position).toEqual(oldNode.position);
    }

    const newNode = preserved.canvas.nodes.find((n) => n.id === 'step_b');
    expect(newNode).toBeDefined();
    for (const oldNode of customCanvas.nodes) {
      const dx = Math.abs((newNode?.position.x ?? 0) - oldNode.position.x);
      const dy = Math.abs((newNode?.position.y ?? 0) - oldNode.position.y);
      expect(dx >= 240 || dy >= 82).toBe(true);
    }
  });
});
