import { describe, expect, it } from 'vitest'
import { buildSkeletonDraft } from './default-skeleton'
import { isBlankWorkflowDraft } from './workflow-editor-guide'

describe('isBlankWorkflowDraft', () => {
  it('recognizes the untouched new workflow skeleton', () => {
    const draft = buildSkeletonDraft()
    expect(isBlankWorkflowDraft(draft.canvas, draft.business)).toBe(true)
  })

  it('stops treating the workflow as blank after an Agent is configured', () => {
    const draft = buildSkeletonDraft()
    const agent = draft.business.nodes.agent_a
    if (agent.kind !== 'agent') throw new Error('expected Agent config')
    draft.business.nodes.agent_a = { ...agent, instruction: '整理用户资料' }
    expect(isBlankWorkflowDraft(draft.canvas, draft.business)).toBe(false)
  })

  it('does not throw when older Agent config omits optional collections', () => {
    const draft = buildSkeletonDraft()
    const agent = draft.business.nodes.agent_a
    if (agent.kind !== 'agent') throw new Error('expected Agent config')
    Object.assign(agent, { inputs: undefined, outputSchema: undefined })
    expect(isBlankWorkflowDraft(draft.canvas, draft.business)).toBe(true)
  })
})
