import { describe, expect, it } from 'vitest'
import type { SchemaField } from '@workbench-workflow/contracts'
import { buildFireForm } from '../triggers/trigger-config'
import { rawToStartInput } from './start-input-form'

describe('正式运行与触发器输入', () => {
  const schema: SchemaField[] = [{
    name: 'items', label: '订单行', type: 'array', itemType: 'object',
    fields: [{ name: 'id', type: 'number', required: true }, { name: 'qty', type: 'number', defaultValue: 1 }],
  }]

  it('保留映射字段的嵌套结构，在提交前标出错误元素与字段', () => {
    const { fields } = buildFireForm({
      type: 'webhook',
      config: { inputMapping: { items: { source: 'payload', path: 'body.items' } } },
    }, schema)
    expect(fields[0]).toMatchObject(schema[0])
    expect(rawToStartInput(fields, { items: '[{"id":2},{}]' }).errors.items).toContain('items.1.id')
    expect(rawToStartInput(fields, { items: '[{"id":2}]' }).value.items).toEqual([{ id: 2, qty: 1 }])
  })

  it('允许必填输入使用正式版声明的默认值', () => {
    const result = rawToStartInput([{ name: 'n', type: 'number', required: true, defaultValue: 0 }], { n: '' })
    expect(result).toEqual({ value: { n: 0 }, valid: true, errors: {} })
  })
})
