import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import * as api from '@/features/workflows/api/workflows-api'
import { InboxPopover } from './inbox-popover'

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>()
  return {
    ...actual,
    Link: ({
      children,
      to,
      ...rest
    }: {
      children: React.ReactNode
      to: string
    }) => (
      <a href={to} {...rest}>
        {children}
      </a>
    ),
  }
})

vi.mock('@/features/workflows/api/workflows-api', async (importOriginal) => {
  const actual = await importOriginal<
    typeof import('@/features/workflows/api/workflows-api')
  >()
  return {
    ...actual,
    listInboxNotifications: vi.fn(),
    retryRunFromInbox: vi.fn(),
    dismissInboxNotification: vi.fn(),
    reconcileInboxNotification: vi.fn(),
    respondToIntervention: vi.fn(),
  }
})

function renderWithQuery(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

const sampleItem: api.InboxNotificationListItem = {
  id: 'rec-1',
  workflowId: 'wf-1',
  workflowName: 'Studio 资产核验到 OA 审批闭环验证',
  runId: 'run-1',
  workflowVersion: 2,
  businessIdentifier: null,
  notificationId: 'notif-1',
  completionMode: 'shared',
  status: 'sent',
  recipientUsers: ['900000000000000002'],
  lastError: null,
  failureReason: '[EXECUTION_BLOCKED] Studio requires_authorization',
  engineStatus: 'FAILED',
  title: '工作流「Studio 资产核验到 OA 审批闭环验证」执行失败',
  content: '运行实例：run-1\n版本：v2\n请解除阻塞或排查原因后，点击下方「从断点继续」从当前节点恢复执行（已完成的上游步骤自动保留）。',
  canRetry: true,
  canDismiss: true,
  createdAt: '2026-12-28T09:00:00.000Z',
  updatedAt: '2026-12-28T09:00:00.000Z',
}

describe('InboxPopover', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('展示未处理角标并在点击后支持交互式重新执行与关闭', async () => {
    vi.mocked(api.listInboxNotifications).mockResolvedValue({
      pendingCount: 1,
      items: [sampleItem],
    })
    vi.mocked(api.retryRunFromInbox).mockResolvedValue({ runId: 'run-2' })
    vi.mocked(api.dismissInboxNotification).mockResolvedValue({
      dismissed: true,
      status: 'expired',
    })

    const screen = await renderWithQuery(<InboxPopover />)
    await expect.element(screen.getByTestId('inbox-pending-badge')).toHaveTextContent('1')

    await screen.getByTestId('inbox-popover-trigger').click()
    await expect
      .element(
        screen.getByText('工作流「Studio 资产核验到 OA 审批闭环验证」执行失败')
      )
      .toBeVisible()

    await expect
      .element(
        screen.getByText('阻塞/失败原因：[EXECUTION_BLOCKED] Studio requires_authorization')
      )
      .toBeVisible()

    // 展开交互式断点续跑输入框并提交
    await screen.getByRole('button', { name: '从断点继续' }).click()
    await screen.getByRole('button', { name: '确认从断点继续' }).click()
    expect(api.retryRunFromInbox).toHaveBeenCalledWith('run-1')

    // 点击关闭同步关闭卡片
    await screen.getByRole('button', { name: '关闭' }).click()
    expect(api.dismissInboxNotification).toHaveBeenCalledWith('rec-1')
  })

  it('支持渲染等待人工确认卡片，选择预设选项并附带自定义输入提交', async () => {
    vi.mocked(api.listInboxNotifications).mockResolvedValue({
      pendingCount: 1,
      items: [
        {
          id: 'rec-human-1',
          kind: 'human_intervention',
          interventionId: 'int-1',
          intervention: {
            id: 'int-1',
            nodeId: 'collect_agent',
            agentCode: 'wf-data-collector',
            conversationId: 'conv-1',
            round: 1,
            question: '请选择目标成本中心，并补充说明预算归属。',
            options: [
              { label: '研发中心', value: 'rd' },
              { label: '市场部', value: 'mkt' },
            ],
            allowCustomInput: true,
            inputPlaceholder: '填写补充说明',
            status: 'pending',
          },
          workflowId: 'wf-1',
          workflowName: 'Studio 资产核验到 OA 审批闭环验证',
          runId: 'run-1',
          workflowVersion: 4,
          businessIdentifier: null,
          notificationId: 'ntf-human-1',
          completionMode: 'shared',
          status: 'sent',
          recipientUsers: ['900000000000000002'],
          lastError: null,
          failureReason: null,
          engineStatus: 'WAITING_HUMAN',
          title: '工作流「Studio 资产核验到 OA 审批闭环验证」需要您确认',
          content: '请选择目标成本中心，并补充说明预算归属。',
          canRetry: false,
          canDismiss: true,
          createdAt: '2026-12-28T09:00:00.000Z',
          updatedAt: '2026-12-28T09:00:00.000Z',
        },
      ],
    })
    vi.mocked(api.respondToIntervention).mockResolvedValue({
      success: true,
      message: '已收到您的确认，正在原会话中继续执行',
    })

    const screen = await renderWithQuery(<InboxPopover />)
    await screen.getByTestId('inbox-popover-trigger').click()

    await expect
      .element(screen.getByText('工作流「Studio 资产核验到 OA 审批闭环验证」需要您确认'))
      .toBeVisible()

    await screen.getByRole('button', { name: '研发中心' }).click()
    await screen.getByPlaceholder('填写补充说明').fill('按 Q4 专项预算')
    await screen.getByRole('button', { name: '确认并继续' }).click()

    expect(api.respondToIntervention).toHaveBeenCalledWith('int-1', {
      action: 'reply',
      selectedOption: 'rd',
      customInput: '按 Q4 专项预算',
    })
  })
})
