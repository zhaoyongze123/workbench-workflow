import Papa from 'papaparse'
import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-react'
import { tableCsv } from '@/lib/table-csv'
import { RichResultView } from './rich-result-view'

describe('执行结果', () => {
  it('保留异构列、中文、换行、负数和嵌套值，防止表头和单元格变成公式', () => {
    const csv = tableCsv([
      { 编号: '中,"文"\n订单', 数量: -1, '=公式': '=1+2' },
      { 备注: '  +A1', 明细: { 合格: true } },
    ])
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(Papa.parse(csv).data).toEqual([
      ['编号', '数量', "'=公式", '备注', '明细'],
      ['中,"文"\n订单', '-1', "'=1+2", '', ''],
      ['', '', '', "'  +A1", '{"合格":true}'],
    ])
  })

  it('只为相应的结果展示操作，禁止不安全的产物链接', async () => {
    const screen = await render(
      <RichResultView
        allowExport
        data={{
          report: '# 报告',
          rows: [{ a: 1 }],
          title: '文本',
          files: [
            { name: '报告', url: 'https://example.org/report.pdf' },
            { name: '非法', url: 'javascript:void(0)' },
          ],
        }}
      />
    )
    await expect
      .element(screen.getByRole('button', { name: '下载 Markdown' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: '导出 CSV' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: '复制标题' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('link'))
      .toHaveAttribute('href', 'https://example.org/report.pdf')
    await expect.element(screen.getByText('非法（链接不可用）')).toBeVisible()
  })
})
