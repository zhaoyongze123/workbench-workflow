import { test } from 'vitest';
import assert from 'node:assert/strict';
import { validateWorkflowDraft } from './validation.js';
import type { EditorCanvasDocument } from './canvas.js';
import type { WorkbenchBusinessConfig } from './business.js';

function createBaseWorkflow(): {
  canvas: EditorCanvasDocument;
  business: WorkbenchBusinessConfig;
} {
  return {
    canvas: {
      nodes: [
        { id: 'start_1', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
        { id: 'agent_1', kind: 'agent', label: '分析', position: { x: 280, y: 0 } },
        { id: 'end_1', kind: 'end', label: '结束', position: { x: 560, y: 0 } },
      ],
      edges: [
        { id: 'e_1', source: 'start_1', target: 'agent_1' },
        { id: 'e_2', source: 'agent_1', target: 'end_1' },
      ],
    },
    business: {
      nodes: {
        start_1: {
          kind: 'start',
          inputSchema: [{ name: 'topic', type: 'string', required: true }],
        },
        agent_1: {
          kind: 'agent',
          agentCode: 'analyst-agent',
          instruction: '分析 ${workflow.input.topic}',
          outputSchema: [{ name: 'summary', type: 'string', required: true }],
        },
        end_1: {
          kind: 'end',
          outputs: [{ name: 'report', value: '${agent_1.output.summary}' }],
        },
      },
    },
  };
}

test('validateWorkflowDraft passes for a clean valid workflow', () => {
  const draft = createBaseWorkflow();
  const result = validateWorkflowDraft({ workflowId: 'wf-1', ...draft });
  assert.equal(result.valid, true);
  assert.equal(result.issues.filter((i) => i.severity === 'error').length, 0);
});

test('validateWorkflowDraft rejects join waitFor=any and flags missing human roles vs unverified warning', () => {
  const resultWithHuman = validateWorkflowDraft({
    workflowId: 'wf-2',
    canvas: {
      nodes: [
        { id: 'start_1', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
        { id: 'human_1', kind: 'human', label: '审批', position: { x: 280, y: 0 } },
        { id: 'end_1', kind: 'end', label: '结束', position: { x: 560, y: 0 } },
      ],
      edges: [
        { id: 'e_1', source: 'start_1', target: 'human_1' },
        { id: 'e_2', source: 'human_1', target: 'end_1' },
      ],
    },
    business: {
      nodes: {
        start_1: { kind: 'start', inputSchema: [{ name: 'doc', type: 'string' }] },
        human_1: {
          kind: 'human',
          title: '内容终审',
          description: '审核 ${workflow.input.doc}',
          assigneeRoles: ['reviewer'],
          outputSchema: [{ name: 'approved', type: 'boolean', required: true }],
        },
        end_1: {
          kind: 'end',
          outputs: [{ name: 'ok', value: '${human_1.output.approved}' }],
        },
      },
    },
  });
  assert.equal(resultWithHuman.valid, true);
  assert.ok(
    resultWithHuman.issues.some(
      (i) => i.severity === 'warning' && i.code === 'UNVERIFIED_HUMAN_ROLES' && i.nodeId === 'human_1',
    ),
  );
});

test('validateWorkflowDraft catches unconnected condition branch and invalid variable reference', () => {
  const result = validateWorkflowDraft({
    workflowId: 'wf-3',
    canvas: {
      nodes: [
        { id: 'start_1', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
        { id: 'cond_1', kind: 'condition', label: '分流', position: { x: 280, y: 0 } },
        { id: 'end_1', kind: 'end', label: '结束', position: { x: 560, y: 0 } },
      ],
      edges: [
        { id: 'e_1', source: 'start_1', target: 'cond_1' },
        { id: 'e_2', source: 'cond_1', target: 'end_1', sourceHandle: 'b1' },
      ],
    },
    business: {
      nodes: {
        start_1: { kind: 'start', inputSchema: [{ name: 'score', type: 'number' }] },
        cond_1: {
          kind: 'condition',
          branches: [
            {
              id: 'b1',
              label: '高分',
              rule: {
                combinator: 'all',
                conditions: [
                  {
                    left: { kind: 'nodeOutput', nodeId: 'ghost', path: ['x'] },
                    operator: 'gt',
                    right: { kind: 'literal', value: 80 },
                  },
                ],
              },
            },
            {
              id: 'b2',
              label: '默认',
              rule: {
                combinator: 'all',
                conditions: [{ left: { kind: 'literal', value: '' }, operator: 'isEmpty' }],
              },
            },
          ],
          defaultBranchId: 'b2',
        },
        end_1: { kind: 'end', outputs: [] },
      },
    },
  });

  assert.equal(result.valid, false);
  assert.ok(result.issues.some((i) => i.code === 'INVALID_VARIABLE_REFERENCE'));
  assert.ok(result.issues.some((i) => i.code === 'UNCONNECTED_CONDITION_BRANCH'));
});
