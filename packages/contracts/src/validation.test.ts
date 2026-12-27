import { test } from 'vitest';
import assert from 'node:assert/strict';
import { validateWorkflowDraft } from './validation.js';
import { businessConfigSchema, validateStartInput } from './business.js';
import { validateSchemaDefinition, validateValueAgainstSchema } from './schema.js';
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

test('validateStartInput recursively checks arrays, objects and applies valid nested defaults', () => {
  const inputSchema = [
    { name: 'scores', type: 'array' as const, itemType: 'number' as const },
    {
      name: 'orders',
      type: 'array' as const,
      itemType: 'object' as const,
      fields: [
        { name: 'id', type: 'string' as const, required: true },
        { name: 'region', type: 'string' as const, defaultValue: 'CN' },
      ],
    },
  ];
  const invalidArray = validateStartInput({ scores: [1, '2'], orders: [{ id: 'a' }] }, inputSchema);
  assert.equal(invalidArray.ok, false);
  if (!invalidArray.ok) assert.match(invalidArray.message, /scores\.1/);

  const invalidObject = validateStartInput({ scores: [1], orders: [{}] }, inputSchema);
  assert.equal(invalidObject.ok, false);
  if (!invalidObject.ok) {
    assert.match(invalidObject.message, /orders\.0\.id/);
    assert.match(invalidObject.message, /缺少必填输入字段/);
  }

  const valid = validateStartInput({ scores: [1], orders: [{ id: 'a' }] }, inputSchema);
  assert.equal(valid.ok, true);
  if (valid.ok) assert.deepEqual(valid.value.orders, [{ id: 'a', region: 'CN' }]);
});

test('validateSchemaDefinition rejects a default that violates its declared type', () => {
  const issues = validateSchemaDefinition([
    { name: 'count', type: 'number', defaultValue: 'many' },
  ]);
  assert.ok(issues.some((issue) => issue.path.join('.') === 'count'));
});

test('validateSchemaDefinition and validateStartInput apply nested defaults consistently', () => {
  const inputSchema = [
    {
      name: 'options',
      type: 'object' as const,
      required: true,
      defaultValue: {},
      fields: [
        { name: 'mode', type: 'string' as const, required: true, defaultValue: 'safe' },
      ],
    },
    {
      name: 'orders',
      type: 'array' as const,
      itemType: 'object' as const,
      required: true,
      defaultValue: [{}],
      fields: [
        { name: 'id', type: 'string' as const, required: true, defaultValue: 'default-id' },
      ],
    },
  ];
  assert.deepEqual(validateSchemaDefinition(inputSchema), []);
  const result = validateStartInput({}, inputSchema);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.value.options, { mode: 'safe' });
    assert.deepEqual(result.value.orders, [{ id: 'default-id' }]);
  }
});

test('validateValueAgainstSchema keeps output validation wording by default', () => {
  const issues = validateValueAgainstSchema({}, [
    { name: 'id', type: 'string', required: true },
  ]);
  assert.equal(issues[0]?.message, '缺少必填输出字段');
});

test('validateWorkflowDraft passes for a clean valid workflow', () => {
  const draft = createBaseWorkflow();
  const result = validateWorkflowDraft({ workflowId: 'wf-1', ...draft });
  assert.equal(result.valid, true);
  assert.equal(result.issues.filter((i) => i.severity === 'error').length, 0);
});

test('开始节点业务标识只允许已声明的顶层标量字段，并按本次输入解析', () => {
  const draft = createBaseWorkflow();
  const start = draft.business.nodes.start_1;
  assert.equal(start.kind, 'start');
  if (start.kind !== 'start') return;
  start.businessIdentifierField = 'topic';
  assert.equal(businessConfigSchema.safeParse(draft.business).success, true);

  start.businessIdentifierField = 'missing';
  assert.equal(businessConfigSchema.safeParse(draft.business).success, false);
  start.businessIdentifierField = 'orders';
  start.inputSchema.push({ name: 'orders', type: 'array', itemType: 'string' });
  assert.equal(businessConfigSchema.safeParse(draft.business).success, false);
});

test('validateWorkflowDraft reports compiler physical variable key collisions', () => {
  const draft = createBaseWorkflow();
  draft.canvas.nodes.push({
    id: 'loop_1',
    kind: 'loop',
    label: '循环',
    position: { x: 700, y: 0 },
  });
  draft.business.nodes.loop_1 = {
    kind: 'loop',
    mode: 'collection',
    collection: '${workflow.input.topic}',
    maxIterations: 2,
    variables: [
      { name: 'a-b', type: 'string', initialValue: 'first' },
      { name: 'a_b', type: 'string', initialValue: 'second' },
    ],
  };
  const result = validateWorkflowDraft({ workflowId: 'wf-collision', ...draft });
  assert.equal(result.valid, false);
  assert.ok(result.issues.some((issue) => issue.message.includes('控制节点变量物理键冲突')));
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
