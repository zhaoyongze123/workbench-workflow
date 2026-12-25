import { expect, test } from 'vitest'

const assert = {
  ok: (v: unknown, msg?: string) => expect(Boolean(v), msg).toBe(true),
  equal: (a: unknown, b: unknown, msg?: string) => expect(a, msg).toBe(b),
  deepEqual: (a: unknown, b: unknown, msg?: string) => expect(a, msg).toEqual(b),
  doesNotThrow: (fn: () => void) => expect(fn).not.toThrow(),
}
import {
  businessConfigSchema,
  compileWorkflowDraft,
  computeVariableVisibility,
  editorCanvasDocumentSchema,
  findInvalidReferences,
} from '@workbench-workflow/contracts'
import {
  WORKFLOW_SCENARIOS,
  buildScenarioDraft,
  resolveSuggestedScenarioName,
} from './workflow-scenarios'

test('all workflow scenarios conform to canvas and business schemas', () => {
  assert.equal(WORKFLOW_SCENARIOS.length, 6)
  for (const scenario of WORKFLOW_SCENARIOS) {
    const draft = buildScenarioDraft(scenario.id)
    assert.doesNotThrow(() => {
      editorCanvasDocumentSchema.parse(draft.canvas)
      businessConfigSchema.parse(draft.business)
    }, `Scenario ${scenario.id} failed schema validation`)
    assert.ok(
      draft.canvas.nodes.some((n) => n.kind === 'start'),
      `${scenario.id} missing start node`
    )
    assert.ok(
      draft.canvas.nodes.some((n) => n.kind === 'end'),
      `${scenario.id} missing end node`
    )
  }
})

test('every ready-to-publish scenario compiles cleanly with zero invalid variable references', () => {
  const readyScenarios = WORKFLOW_SCENARIOS.filter((s) => s.readyToPublish)
  assert.ok(readyScenarios.length >= 5)

  for (const scenario of readyScenarios) {
    const { canvas, business } = buildScenarioDraft(scenario.id)

    // Variable visibility & reference check
    const visibility = computeVariableVisibility(canvas, business)
    for (const node of canvas.nodes) {
      const config = business.nodes[node.id]
      assert.ok(config, `${scenario.id}: missing business config for ${node.id}`)
      const allowedTokens = (visibility[node.id] ?? []).map((v) => v.token)
      if (config.kind === 'agent') {
        assert.ok(config.agentCode.trim().length > 0, `${scenario.id}:${node.id} missing agentCode`)
        assert.ok(config.instruction.trim().length > 0, `${scenario.id}:${node.id} missing instruction`)
        const invalid = findInvalidReferences(
          { instruction: config.instruction, inputs: config.inputs ?? {} },
          allowedTokens
        )
        assert.deepEqual(
          invalid,
          [],
          `${scenario.id}:${node.id} has invalid references: ${invalid.join(', ')}`
        )
      } else if (config.kind === 'end') {
        for (const output of config.outputs) {
          const invalid = findInvalidReferences(output.value, allowedTokens)
          assert.deepEqual(
            invalid,
            [],
            `${scenario.id}:end output ${output.name} has invalid references: ${invalid.join(', ')}`
          )
        }
      }
    }

    // Full Conductor compilation check
    const compiled = compileWorkflowDraft({
      workflowId: `wf_${scenario.id}`,
      version: 1,
      canvas,
      business,
    })
    assert.ok(
      compiled.workflowDef.tasks.length > 0,
      `${scenario.id} compiled to 0 tasks`
    )
  }
})

test('resolveSuggestedScenarioName updates default name unless user customized it', () => {
  assert.equal(
    resolveSuggestedScenarioName('业务日报自动生成', 'daily-report', 'parallel-research'),
    '多维度并行调研汇总'
  )
  assert.equal(
    resolveSuggestedScenarioName('', 'blank', 'ticket-triage'),
    '客户工单智能分流'
  )
  assert.equal(
    resolveSuggestedScenarioName('Q4 财务简报', 'daily-report', 'content-approval'),
    'Q4 财务简报'
  )
})
