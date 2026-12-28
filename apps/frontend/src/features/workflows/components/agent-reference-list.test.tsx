import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { AgentReferenceList } from './agent-reference-list'

const mocks = vi.hoisted(() => ({
  listAgentReferences: vi.fn(),
  listAgents: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    className,
    to,
  }: {
    children: React.ReactNode
    className?: string
    to: string
  }) => (
    <a className={className} href={to}>
      {children}
    </a>
  ),
}))

vi.mock('../api/workflows-api', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../api/workflows-api')>()
  return {
    ...actual,
    listAgentReferences: mocks.listAgentReferences,
    listAgents: mocks.listAgents,
  }
})

function renderWithQuery(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

describe('AgentReferenceList', () => {
  it('renders nothing when no agent code is selected', async () => {
    const screen = await renderWithQuery(
      <AgentReferenceList agentCodes={[]} nodeId='agent_a' workflowId='wf-1' />
    )
    await expect
      .element(screen.getByTestId('agent-reference-trigger'))
      .not.toBeInTheDocument()
  })

  it('shows compact reference count trigger and Popover list without dev scope copy when catalog is unsupported', async () => {
    mocks.listAgents.mockRejectedValue(
      Object.assign(new Error('Agent 目录能力暂未开放'), {
        status: 501,
        code: 'CAPABILITY_UNSUPPORTED',
      })
    )
    mocks.listAgentReferences.mockResolvedValue({
      agentCode: 'calc-agent',
      ownerScope: 'unowned',
      references: [
        {
          agentCode: 'calc-agent',
          workflowId: 'wf-1',
          workflowName: '最小闭环验证',
          nodeId: 'agent_a',
          nodeLabel: 'Agent A',
          source: 'draft',
          version: null,
          versionLabel: null,
          workflowEnabled: true,
        },
        {
          agentCode: 'calc-agent',
          workflowId: 'wf-1',
          workflowName: '最小闭环验证',
          nodeId: 'agent_a',
          nodeLabel: 'Agent A',
          source: 'published',
          version: 4,
          versionLabel: '1.0.3',
          workflowEnabled: true,
        },
      ],
    })

    const screen = await renderWithQuery(
      <div className='flex justify-end p-8'>
        <AgentReferenceList
          agentCodes={['calc-agent']}
          nodeId='agent_a'
          workflowId='wf-1'
        />
      </div>
    )

    const trigger = screen.getByTestId('agent-reference-trigger')
    await expect.element(trigger).toHaveTextContent('被 2 处引用')

    await trigger.click()

    await expect.element(screen.getByText('引用影响')).toBeVisible()
    await expect.element(screen.getByText('已启用 · v1.0.3')).toBeVisible()
    await expect
      .element(screen.getByText(/本地未归属工作流/))
      .not.toBeInTheDocument()
    await expect.element(screen.getByText('未核验')).not.toBeInTheDocument()
  })
})
