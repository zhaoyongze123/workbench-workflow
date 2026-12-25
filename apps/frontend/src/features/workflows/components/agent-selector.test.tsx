import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { ApiError } from '@/lib/api-client'
import { listAgents } from '@/features/workflows/api/workflows-api'
import { AgentSelector } from './agent-selector'

vi.mock('@/features/workflows/api/workflows-api', async (importOriginal) => {
  const actual = await importOriginal<
    typeof import('@/features/workflows/api/workflows-api')
  >()
  return {
    ...actual,
    listAgents: vi.fn(),
  }
})

function renderWithQuery(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>
  )
}

describe('AgentSelector', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('展示加载中状态并保留已有配置', async () => {
    vi.mocked(listAgents).mockImplementation(() => new Promise(() => {}))
    const screen = await renderWithQuery(
      <AgentSelector onChange={vi.fn()} value='legacy-agent' />
    )
    await expect
      .element(screen.getByText('正在加载 Agent 目录…'))
      .toBeVisible()
    await expect.element(screen.getByText('legacy-agent')).toBeVisible()
  })

  it('能力未开放（501）时不显示手动输入框并保留已有配置', async () => {
    vi.mocked(listAgents).mockRejectedValue(
      new ApiError('未开放', 501, [], 'CAPABILITY_UNSUPPORTED')
    )
    const onChange = vi.fn()
    const screen = await renderWithQuery(
      <AgentSelector onChange={onChange} value='existing-agent' />
    )
    await expect
      .element(screen.getByText('Agent 目录能力暂未在 Workbench 平台开放'))
      .toBeVisible()
    await expect.element(screen.getByText('existing-agent')).toBeVisible()
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.container.querySelector('input')).toBeNull()
  })

  it('无权限（401/403）时展示无权限提示并保留已有配置', async () => {
    vi.mocked(listAgents).mockRejectedValue(new ApiError('无权限', 403))
    const screen = await renderWithQuery(
      <AgentSelector onChange={vi.fn()} value='reviewer-agent' />
    )
    await expect
      .element(
        screen.getByText('无权限访问 Agent 目录，请确认 Workbench 登录状态或权限')
      )
      .toBeVisible()
    await expect.element(screen.getByText('reviewer-agent')).toBeVisible()
  })

  it('连接失败时展示失败提示并支持点击重试加载', async () => {
    vi.mocked(listAgents)
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce([
        { code: 'calc-agent', name: '计算 Agent', role: '定价', description: '' },
      ])
    const screen = await renderWithQuery(
      <AgentSelector onChange={vi.fn()} value='' />
    )
    await expect.element(screen.getByText('Agent 目录加载失败')).toBeVisible()
    await screen.getByRole('button', { name: '重试' }).click()
    await expect.element(screen.getByText('选择 Agent…')).toBeVisible()
    expect(listAgents).toHaveBeenCalledTimes(2)
  })

  it('空状态时展示暂无可用 Agent 与刷新按钮并保留已有配置', async () => {
    vi.mocked(listAgents).mockResolvedValue([])
    const screen = await renderWithQuery(
      <AgentSelector onChange={vi.fn()} value='saved-agent' />
    )
    await expect.element(screen.getByText('暂无可用 Agent')).toBeVisible()
    await expect.element(screen.getByRole('button', { name: '刷新' })).toBeVisible()
    await expect.element(screen.getByText('saved-agent')).toBeVisible()
  })
})
