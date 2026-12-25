import { expect, test } from 'vitest'

const assert = {
  ok: (v: unknown, msg?: string) => expect(Boolean(v), msg).toBe(true),
  equal: (a: unknown, b: unknown, msg?: string) => expect(a, msg).toBe(b),
  deepEqual: (a: unknown, b: unknown, msg?: string) => expect(a, msg).toEqual(b),
}
import {
  WORKFLOW_INPUT_PIN_KEY,
  extractSampleFields,
  inferSchemaFromSample,
  renderTemplatePreview,
  resolveTokenFromPinned,
} from './data-pinning'

test('extractSampleFields discovers nested paths and types from real sample output', () => {
  const fields = extractSampleFields({
    summary: '核心指标稳步上升',
    metrics: { dau: 12840, conversionRate: 4.8 },
    items: [{ name: '华东', value: 120 }],
  })

  const paths = fields.map((f) => f.path.join('.'))
  assert.ok(paths.includes('summary'))
  assert.ok(paths.includes('metrics'))
  assert.ok(paths.includes('metrics.dau'))
  assert.ok(paths.includes('metrics.conversionRate'))
  assert.ok(paths.includes('items'))

  const dauField = fields.find((f) => f.path.join('.') === 'metrics.dau')
  assert.equal(dauField?.type, 'number')
  assert.equal(dauField?.sampleValue, 12840)
})

test('inferSchemaFromSample builds top-level schema fields cleanly', () => {
  const schema = inferSchemaFromSample({
    report: '# 今日简报',
    score: 96,
    approved: true,
    rows: [{ region: '华东', orders: 42 }],
  })
  assert.equal(schema.length, 4)
  assert.equal(schema.find((s) => s.name === 'score')?.type, 'number')
  assert.equal(schema.find((s) => s.name === 'approved')?.type, 'boolean')
  assert.equal(schema.find((s) => s.name === 'rows')?.itemType, 'object')
})

test('resolveTokenFromPinned and renderTemplatePreview interpolate real pinned values', () => {
  const pinned = {
    [WORKFLOW_INPUT_PIN_KEY]: { topic: '双十一转化率复盘' },
    agent_a: {
      summary: '昨日总 GMV 同比增长 18.4%',
      metrics: { topChannel: '小程序直播' },
    },
  }

  const single = resolveTokenFromPinned('${agent_a.output.metrics.topChannel}', pinned)
  assert.equal(single.found, true)
  assert.equal(single.value, '小程序直播')

  const preview = renderTemplatePreview(
    '请围绕「${workflow.input.topic}」撰写报告，重点分析：${agent_a.output.summary}（核心渠道：${agent_a.output.metrics.topChannel}），并补充 ${agent_b.output.conclusion}。',
    pinned
  )

  assert.equal(preview.tokenCount, 4)
  assert.equal(preview.resolvedCount, 3)
  assert.deepEqual(preview.missingTokens, ['${agent_b.output.conclusion}'])
  assert.ok(preview.rendered.includes('双十一转化率复盘'))
  assert.ok(preview.rendered.includes('昨日总 GMV 同比增长 18.4%'))
  assert.ok(preview.rendered.includes('小程序直播'))
  assert.ok(preview.rendered.includes('[待试跑固定: agent_b.output.conclusion]'))
})
