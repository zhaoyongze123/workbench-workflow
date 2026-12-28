import {
  compileWorkflowDraft,
  parseWorkflowImportPayload,
  workflowExportDocumentSchema,
} from '@workbench-workflow/contracts'
import { describe, expect, it } from 'vitest'
import { WORKFLOW_EXAMPLES } from './index'

describe('workflow import examples', () => {
  it('ships five valid import documents with no platform Agent bindings', () => {
    expect(WORKFLOW_EXAMPLES).toHaveLength(5)

    for (const example of WORKFLOW_EXAMPLES) {
      const checked = workflowExportDocumentSchema.parse(example.document)
      const imported = parseWorkflowImportPayload(checked)
      expect(imported.success, example.id).toBe(true)
      expect(checked.workflow.name).toBe(example.name)
      expect(checked.workflow.canvas.nodes.length).toBeGreaterThan(1)
      expect(
        checked.triggers.every(
          (trigger) => trigger.type === 'schedule' || trigger.type === 'manual'
        )
      ).toBe(true)

      for (const config of Object.values(checked.workflow.business.nodes)) {
        if (config.kind === 'agent') {
          expect(
            config.agentCode,
            `${example.id} must leave Agent selection to the user`
          ).toBe('')
        }
      }

      // 示例不能指向虚构的平台资源；仅在编译校验副本中填入非持久化标识。
      const compileBusiness = {
        nodes: Object.fromEntries(
          Object.entries(checked.workflow.business.nodes).map(
            ([nodeId, config]) => [
              nodeId,
              config.kind === 'agent'
                ? { ...config, agentCode: 'compile-check-only' }
                : config,
            ]
          )
        ),
      }
      expect(() =>
        compileWorkflowDraft({
          workflowId: `example_${example.id}`,
          version: 1,
          canvas: checked.workflow.canvas,
          business: compileBusiness,
        })
      ).not.toThrow()
    }
  })

  it('covers the requested workflow shapes and required customer inputs', () => {
    const byId = Object.fromEntries(
      WORKFLOW_EXAMPLES.map((example) => [example.id, example.document])
    )
    const daily = byId['daily-industry-brief']!
    const contract = byId['contract-review']!
    const parallel = byId['parallel-market-research']!
    const quality = byId['article-quality-loop']!
    const customer = byId['customer-needs-report']!

    expect(daily.triggers.map((trigger) => trigger.type)).toContain('schedule')
    expect(daily.triggers[0].config.staticInput).toMatchObject({
      industry: expect.any(String),
    })
    expect(daily.workflow.canvas.edges).toHaveLength(3)
    expect(
      contract.workflow.canvas.nodes.some((node) => node.kind === 'human')
    ).toBe(true)
    expect(
      contract.workflow.canvas.nodes.some((node) => node.kind === 'condition')
    ).toBe(true)
    expect(
      parallel.workflow.canvas.nodes.some((node) => node.kind === 'parallel')
    ).toBe(true)
    expect(
      parallel.workflow.canvas.nodes.some((node) => node.kind === 'join')
    ).toBe(true)
    expect(
      quality.workflow.canvas.nodes.some((node) => node.kind === 'loop')
    ).toBe(true)
    expect(contract.workflow.business.nodes.human?.kind).toBe('human')
    if (contract.workflow.business.nodes.human?.kind === 'human') {
      expect(contract.workflow.business.nodes.human.description).toContain(
        '${screen.output.findings}'
      )
    }
    if (quality.workflow.business.nodes.loop?.kind === 'loop') {
      expect(quality.workflow.business.nodes.loop.onMaxIterationsExceeded).toBe(
        'fail'
      )
      expect(
        quality.workflow.business.nodes.loop.variables?.find(
          (variable) => variable.name === 'feedback'
        )?.updateValue
      ).toBe('${review.output.feedback}')
    }
    const start = customer.workflow.business.nodes.start
    expect(
      start?.kind === 'start'
        ? start.inputSchema.map((field) => field.name)
        : []
    ).toEqual(['customerName', 'requestText', 'context', 'outputAudience'])
    const report = customer.workflow.business.nodes.report
    expect(report?.kind === 'agent' ? report.inheritUpstream : undefined).toBe(
      false
    )
    expect(
      report?.kind === 'agent' ? Object.keys(report.inputs ?? {}) : []
    ).toContain('needs')
  })
})
