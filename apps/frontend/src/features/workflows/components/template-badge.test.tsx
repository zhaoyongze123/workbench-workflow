import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { WorkflowEditorProvider } from '../store/workflow-editor-store'
import { TemplateBadgeInput } from './template-badge-input'
import { TemplateBadgeTextarea } from './template-badge-textarea'

function TestProvider({ children }: { children: React.ReactNode }) {
  return (
    <WorkflowEditorProvider
      initialBusiness={{
        nodes: {
          start: {
            kind: 'start',
            inputSchema: [{ name: 'topic', type: 'string', required: true }],
          },
          draft_report: {
            kind: 'agent',
            agentCode: 'writer-agent',
            instruction: '撰写',
            outputSchema: [{ name: 'markdown', type: 'string', required: true }],
          },
          end: { kind: 'end', outputs: [] },
        },
      }}
      initialCanvas={{
        nodes: [
          { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
          {
            id: 'draft_report',
            kind: 'agent',
            label: '撰写报告',
            position: { x: 100, y: 0 },
          },
          { id: 'end', kind: 'end', label: '结束', position: { x: 200, y: 0 } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'draft_report' },
          { id: 'e2', source: 'draft_report', target: 'end' },
        ],
      }}
      workflowId='test-wf-badge'
    >
      {children}
    </WorkflowEditorProvider>
  )
}

describe('TemplateBadgeTextarea & TemplateBadgeInput 变量删除', () => {
  it('点击多行文本框中的变量徽章 × 按钮可彻底删除变量且不回弹', async () => {
    const onChange = vi.fn()
    function Wrapper() {
      const [val, setVal] = useState('审核终稿：\n${draft_report.output.markdown}')
      return (
        <TemplateBadgeTextarea
          onChange={(next) => {
            setVal(next)
            onChange(next)
          }}
          value={val}
        />
      )
    }

    const screen = await render(
      <TestProvider>
        <Wrapper />
      </TestProvider>
    )

    const removeBtn = screen.getByRole('button', {
      name: '移除变量 撰写报告.markdown',
    })
    await expect.element(removeBtn).toBeVisible()
    await removeBtn.click()

    expect(onChange).toHaveBeenLastCalledWith('审核终稿：\n')
    await expect.element(removeBtn).not.toBeInTheDocument()
  })

  it('在多行文本框末尾按 Backspace 可删除紧邻的不可编辑变量徽章', async () => {
    const onChange = vi.fn()
    const screen = await render(
      <TestProvider>
        <TemplateBadgeTextarea
          onChange={onChange}
          value={'前缀\n${draft_report.output.markdown}'}
        />
      </TestProvider>
    )

    const textbox = screen.getByRole('textbox')
    const el = (await textbox.element()) as HTMLElement
    el.focus()
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)

    el.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true })
    )

    expect(onChange).toHaveBeenLastCalledWith('前缀\n')
  })

  it('点击单行输入框中的变量徽章 × 按钮可删除变量', async () => {
    const onChange = vi.fn()
    const screen = await render(
      <TestProvider>
        <TemplateBadgeInput
          onChange={onChange}
          value={'主题:${workflow.input.topic}'}
        />
      </TestProvider>
    )

    const removeBtn = screen.getByRole('button', {
      name: '移除变量 工作流输入.topic',
    })
    await removeBtn.click()

    expect(onChange).toHaveBeenLastCalledWith('主题:')
  })

  it('当字段配置了中文业务名称 label 时徽章优先展示业务名称，底层仍保持英文技术表达式', async () => {
    const screen = await render(
      <WorkflowEditorProvider
        initialBusiness={{
          nodes: {
            start: {
              kind: 'start',
              inputSchema: [
                { name: 'topic', label: '业务主题', type: 'string', required: true },
              ],
            },
            draft_report: {
              kind: 'agent',
              agentCode: 'writer-agent',
              instruction: '撰写',
              outputSchema: [
                { name: 'markdown', label: '报告正文', type: 'string', required: true },
              ],
            },
            end: { kind: 'end', outputs: [] },
          },
        }}
        initialCanvas={{
          nodes: [
            { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
            {
              id: 'draft_report',
              kind: 'agent',
              label: '撰写报告',
              position: { x: 100, y: 0 },
            },
            { id: 'end', kind: 'end', label: '结束', position: { x: 200, y: 0 } },
          ],
          edges: [
            { id: 'e1', source: 'start', target: 'draft_report' },
            { id: 'e2', source: 'draft_report', target: 'end' },
          ],
        }}
        workflowId='test-wf-badge-label'
      >
        <TemplateBadgeTextarea
          value={'${workflow.input.topic} -> ${draft_report.output.markdown}'}
        />
      </WorkflowEditorProvider>
    )

    await expect
      .element(screen.getByText('工作流输入.业务主题'))
      .toBeVisible()
    await expect
      .element(screen.getByText('撰写报告.报告正文'))
      .toBeVisible()
  })
})
