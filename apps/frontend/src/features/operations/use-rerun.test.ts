import { expect, it } from 'vitest'
import { planRerun } from './use-rerun'

const old = {
  runId: 'old',
  workflowId: 'orders',
  workflowVersion: 1,
  versionLabel: '1.0.0',
}
const current = {
  ...old,
  runId: 'new',
  workflowVersion: 2,
  versionLabel: '1.1.0',
}
const workflows = [
  { id: 'orders', publishedVersion: 2, publishedVersionLabel: '1.1.0' },
]

it('单条同版无需再次确认，跨版本提示具体变更', () => {
  expect(planRerun(current, workflows)?.description).toBe('')
  expect(planRerun(old, workflows)?.description).toMatch(/1\.0\.0.*1\.1\.0/)
  expect(planRerun(old, [])).toBeNull()
})

it('批量操作始终要求确认，按每条记录固定本次确认版本', () => {
  expect(planRerun([current], workflows)?.description).toContain('1 条记录')
  const plan = planRerun([old, current], workflows)
  expect(plan?.description).toMatch(/2 条记录.*1 条版本已变更/)
  expect(plan?.targets).toEqual(
    new Map([
      ['old', 2],
      ['new', 2],
    ])
  )
})
