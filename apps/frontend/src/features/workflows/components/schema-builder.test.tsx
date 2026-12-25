import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-react'
import type { SchemaField } from '@workbench-workflow/contracts'
import { SchemaBuilder } from './schema-builder'

describe('SchemaBuilder 业务名称与技术标识分离', () => {
  it('填写中文业务名称自动生成合法唯一的英文标识，并在 Popover 手动修改后停止自动覆盖', async () => {
    let latestSchema: SchemaField[] = []
    function Wrapper() {
      const [schema, setSchema] = useState<SchemaField[]>([])
      return (
        <SchemaBuilder
          onChange={(next) => {
            latestSchema = next
            setSchema(next)
          }}
          schema={schema}
        />
      )
    }

    const screen = await render(<Wrapper />)
    await screen.getByRole('button', { name: '添加字段' }).click()
    expect(latestSchema).toHaveLength(1)
    expect(latestSchema[0].name).toBe('field_1')

    const labelInput = screen.getByRole('textbox', { name: '业务名称' })
    await labelInput.fill('审核意见')
    expect(latestSchema[0].label).toBe('审核意见')
    expect(latestSchema[0].name).toBe('review_comment')

    // 打开详情 Popover 手动修改英文标识
    await screen
      .getByRole('button', { name: '审核意见 变量标识与详情' })
      .click()
    const keyInput = screen.getByRole('textbox', { name: '变量标识' })
    await keyInput.fill('customReviewNote')
    expect(latestSchema[0].name).toBe('customReviewNote')

    // 再次修改中文业务名称时，手动编辑过的标识保持不变
    await labelInput.fill('最终审核意见')
    expect(latestSchema[0].label).toBe('最终审核意见')
    expect(latestSchema[0].name).toBe('customReviewNote')
  })

  it('存量仅有 name 没有 label 的字段可正常展示与兼容更新', async () => {
    let latestSchema: SchemaField[] = [
      { id: 'f1', name: 'insights', type: 'string' },
    ]
    function Wrapper() {
      const [schema, setSchema] = useState<SchemaField[]>(latestSchema)
      return (
        <SchemaBuilder
          onChange={(next) => {
            latestSchema = next
            setSchema(next)
          }}
          schema={schema}
        />
      )
    }

    const screen = await render(<Wrapper />)
    const labelInput = screen.getByRole('textbox', { name: '业务名称' })
    await expect.element(labelInput).toHaveValue('insights')

    // 补充中文业务名称时保留原英文标识 insights
    await labelInput.fill('归因结论')
    expect(latestSchema[0].label).toBe('归因结论')
    expect(latestSchema[0].name).toBe('insights')
  })
})
