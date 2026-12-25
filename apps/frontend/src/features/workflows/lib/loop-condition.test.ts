import { expect, test } from 'vitest'

const assert = {
  equal: (a: unknown, b: unknown, msg?: string) => expect(a, msg).toBe(b),
  deepEqual: (a: unknown, b: unknown, msg?: string) => expect(a, msg).toEqual(b),
}
import {
  buildSimpleLoopExpression,
  conductorPathToToken,
  parseSimpleLoopExpression,
  tokenToConductorPath,
} from './loop-condition'

test('round-trips simple numeric, boolean, and string loop expressions', () => {
  const numExpr = buildSimpleLoopExpression({
    lhsPath: '$.review.output.score',
    operator: 'lt',
    value: '85',
  })
  assert.equal(numExpr, '$.review.output.score < 85')
  assert.deepEqual(parseSimpleLoopExpression(numExpr), {
    lhsPath: '$.review.output.score',
    operator: 'lt',
    value: '85',
  })

  const boolExpr = buildSimpleLoopExpression({
    lhsPath: '$.review.output.passed',
    operator: 'neq',
    value: 'true',
  })
  assert.equal(boolExpr, '$.review.output.passed !== true')
  assert.deepEqual(parseSimpleLoopExpression(boolExpr), {
    lhsPath: '$.review.output.passed',
    operator: 'neq',
    value: 'true',
  })

  const strExpr = buildSimpleLoopExpression({
    lhsPath: '$.review.output.status',
    operator: 'eq',
    value: 'retry',
  })
  assert.equal(strExpr, '$.review.output.status === "retry"')
  assert.deepEqual(parseSimpleLoopExpression(strExpr), {
    lhsPath: '$.review.output.status',
    operator: 'eq',
    value: 'retry',
  })
})

test('returns null for complex JS expressions so they remain in advanced mode', () => {
  assert.equal(
    parseSimpleLoopExpression('(function () { return false; })()'),
    null
  )
  assert.equal(
    parseSimpleLoopExpression('$.a.output.score < 80 && $.a.output.retry === true'),
    null
  )
})

test('converts between variable tokens and Conductor JSON paths', () => {
  assert.equal(
    tokenToConductorPath('${review.output.score}'),
    '$.review.output.score'
  )
  assert.equal(
    conductorPathToToken('$.review.output.score'),
    '${review.output.score}'
  )
})
