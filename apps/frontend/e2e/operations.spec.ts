import { expect, test, type Page } from '@playwright/test'

/**
 * 运营闭环 E2E（真实后端 + 真实 Conductor，不使用 Mock）：
 * 侧边栏清理、Dashboard 真实统计、执行中心 Sheet 详情、人工任务中心、
 * 触发器/触发记录、能力与分享、工作流运行设置渐进式披露。
 *
 * 测试数据治理：
 * - beforeAll 清理名称以 [E2E-OP] 开头的残留工作流与触发器，再创建专用工作流并发布；
 * - 测试能力/分享/触发器均挂在专用工作流上，删除工作流时级联清理；
 * - afterAll 兜底清理残留数据，失败直接抛错避免留下脏数据。
 */
const API_BASE = process.env.E2E_API_URL ?? 'http://127.0.0.1:3000/api'
const PREFIX = '[E2E-OP]'
const WORKFLOW_NAME = `${PREFIX} 运营闭环`
const TRIGGER_NAME = `${PREFIX} 手动触发器`
const CAPABILITY_KEY = 'e2e-op-cap'
const SHARE_NAME = `${PREFIX} 分享快照`

const SKELETON = {
  canvas: {
    nodes: [
      { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 120 } },
      {
        id: 'agent_a',
        kind: 'agent',
        label: 'Agent A',
        position: { x: 260, y: 120 },
      },
      { id: 'end', kind: 'end', label: '结束', position: { x: 520, y: 120 } },
    ],
    edges: [
      { id: 'e_start_a', source: 'start', target: 'agent_a' },
      { id: 'e_a_end', source: 'agent_a', target: 'end' },
    ],
  },
  business: {
    nodes: {
      start: {
        kind: 'start',
        inputSchema: [
          {
            name: 'topic',
            type: 'string',
            required: true,
            description: '需要处理的主题',
          },
        ],
      },
      agent_a: {
        kind: 'agent',
        agentCode: 'calc-agent',
        instruction: '围绕主题「${workflow.input.topic}」总结三条关键事实',
        inputs: {},
        outputSchema: [],
      },
      end: { kind: 'end', outputs: [] },
    },
  },
}

let workflowId: string | null = null
let triggerId: string | null = null
let shareToken: string | null = null
let skipReason: string | null = null

test.beforeAll(async ({ request }) => {
  const health = await request.get(`${API_BASE}/health`).catch(() => null)
  if (!health || !health.ok()) {
    skipReason = `后端未就绪：${API_BASE}/health`
    return
  }

  const listResponse = await request.get(`${API_BASE}/workflows`)
  if (!listResponse.ok()) {
    skipReason = `读取工作流列表失败：${listResponse.status()}`
    return
  }
  const list = (await listResponse.json()) as { id: string; name: string }[]
  for (const item of list) {
    if (!item.name.startsWith(PREFIX)) continue
    const removed = await request.delete(`${API_BASE}/workflows/${item.id}`)
    if (!removed.ok()) {
      skipReason = `清理残留工作流失败：${removed.status()}`
      return
    }
  }

  const triggerListResponse = await request.get(`${API_BASE}/triggers`)
  if (triggerListResponse.ok()) {
    const triggers = (await triggerListResponse.json()) as {
      id: string
      name: string
    }[]
    for (const item of triggers) {
      if (!item.name.startsWith(PREFIX)) continue
      await request.delete(`${API_BASE}/triggers/${item.id}`)
    }
  }

  const createResponse = await request.post(`${API_BASE}/workflows`, {
    data: { name: WORKFLOW_NAME, ...SKELETON },
  })
  if (!createResponse.ok()) {
    skipReason = `创建测试工作流失败：${createResponse.status()}`
    return
  }
  workflowId = ((await createResponse.json()) as { id: string }).id

  const publishResponse = await request.post(
    `${API_BASE}/workflows/${workflowId}/publish`
  )
  if (!publishResponse.ok()) {
    skipReason = `发布测试工作流失败：${publishResponse.status()}`
    return
  }

  const triggerResponse = await request.post(
    `${API_BASE}/workflows/${workflowId}/triggers`,
    {
      data: {
        name: TRIGGER_NAME,
        type: 'manual',
        config: {
          inputMapping: {
            topic: { source: 'literal', value: `${PREFIX} 触发输入` },
          },
        },
        enabled: true,
      },
    }
  )
  if (triggerResponse.ok()) {
    triggerId = ((await triggerResponse.json()) as { id: string }).id
  }

  await request.post(`${API_BASE}/workflows/${workflowId}/capabilities`, {
    data: { key: CAPABILITY_KEY, name: `${PREFIX} 能力` },
  })
  const shareResponse = await request.post(
    `${API_BASE}/workflows/${workflowId}/shares`,
    { data: { name: SHARE_NAME } }
  )
  if (shareResponse.ok()) {
    shareToken = ((await shareResponse.json()) as { token: string }).token
  }
})

test.afterAll(async ({ request }) => {
  if (workflowId) {
    const removed = await request.delete(
      `${API_BASE}/workflows/${workflowId}`
    )
    if (!removed.ok() && removed.status() !== 404) {
      throw new Error(`删除测试工作流失败：${removed.status()}`)
    }
  }
  if (triggerId) {
    const removed = await request.delete(`${API_BASE}/triggers/${triggerId}`)
    if (!removed.ok() && removed.status() !== 404) {
      throw new Error(`删除测试触发器失败：${removed.status()}`)
    }
  }
})

test.beforeEach(() => {
  test.skip(Boolean(skipReason), skipReason ?? '')
})

async function openPage(page: Page, path: string) {
  await page.goto(path)
  await expect(page.locator('[data-slot="sidebar"]')).toBeVisible()
}

test('侧边栏展示业务导航且不包含模板示例项', async ({ page }) => {
  await openPage(page, '/')
  const sidebar = page.locator('[data-slot="sidebar"]')
  for (const label of ['概览', '工作流', '执行中心', '人工任务', '能力与分享']) {
    await expect(sidebar.getByText(label, { exact: true }).first()).toBeVisible()
  }
  // 触发器属于工作流开始节点配置，不再作为独立导航
  await expect(sidebar.getByText('触发器', { exact: true })).toHaveCount(0)
  for (const removed of ['应用', '聊天', '任务', '用户', '帮助中心']) {
    await expect(sidebar.getByText(removed, { exact: true })).toHaveCount(0)
  }
})

test('Dashboard 展示真实统计、图表与最近运行且无重复快捷入口', async ({
  page,
}) => {
  await openPage(page, '/')
  await expect(page.getByRole('heading', { name: '概览' })).toBeVisible()
  for (const title of ['待处理人工任务', '失败的运行', '工作流', '自动触发与对外提供']) {
    await expect(page.getByText(title, { exact: true }).first()).toBeVisible()
  }
  await expect(page.getByText('最近 7 天运行次数')).toBeVisible()
  await expect(page.getByText('最近运行', { exact: true })).toBeVisible()
  // 快速导航按钮已收敛到侧边栏，不再在页面底部重复
  await expect(
    page.getByRole('link', { name: '工作流管理' })
  ).toHaveCount(0)
  await expect(
    page.getByRole('link', { name: '打开执行中心' })
  ).toHaveCount(0)
})

test('执行中心支持次要筛选折叠与 Sheet 运行详情', async ({ page }) => {
  await openPage(page, '/executions')
  await expect(
    page.getByRole('heading', { name: '执行中心' })
  ).toBeVisible()
  await expect(page.locator('[data-testid="run-row"]').first()).toBeVisible()

  // 次要筛选默认折叠，按需展开
  const kindLabel = page.getByText('运行类型', { exact: true })
  await expect(kindLabel).toBeHidden()
  await page.getByRole('button', { name: /更多筛选/ }).click()
  await expect(kindLabel).toBeVisible()

  await page.getByRole('button', { name: '查看详情' }).first().click()
  const sheet = page.getByRole('dialog')
  await expect(sheet.getByText('运行详情', { exact: true })).toBeVisible()
  await expect(sheet.getByRole('tab', { name: /概览/ })).toBeVisible()
  await expect(sheet.getByRole('tab', { name: /任务/ })).toBeVisible()
  await expect(sheet.getByRole('tab', { name: /事件/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
})

test('人工任务中心支持待处理/全部切换', async ({ page }) => {
  await openPage(page, '/human-tasks')
  await expect(page.getByRole('heading', { name: '人工任务' })).toBeVisible()
  await expect(
    page.getByRole('radio', { name: '待处理' }).or(
      page.getByRole('button', { name: '待处理' })
    ).first()
  ).toBeVisible()
  await page.getByText('全部', { exact: true }).first().click()
  // 空态或有数据都属于正常状态，但不能出现加载失败提示
  await expect(page.getByText('加载人工任务失败')).toHaveCount(0)
})

test('触发器配置位于开始节点，支持校验、高级配置、更多操作、触发一次与跳转运行', async ({
  page,
}) => {
  if (!workflowId) throw new Error('workflow fixture 未初始化')
  // 旧 /triggers 入口收敛重定向到工作流列表
  await page.goto('/triggers')
  await expect(page).toHaveURL(/\/workflows$/)

  await page.goto(`/workflows/${workflowId}`)
  await expect(page.locator('.react-flow__node').first()).toBeVisible()
  await page.locator('.react-flow__node').filter({ hasText: '开始' }).click()

  const section = page.getByTestId('workflow-trigger-section')
  await expect(section).toBeVisible()
  const row = section
    .locator('[data-testid="workflow-trigger-item"]')
    .filter({ hasText: TRIGGER_NAME })
  await expect(row).toBeVisible()
  await expect(row.getByText('已启用')).toBeVisible()

  // 添加触发方式：空名称校验 + 高级配置默认折叠
  await section.getByRole('button', { name: '添加触发方式' }).click()
  const dialog = page.getByRole('dialog')
  await expect(
    dialog.getByText('添加触发方式', { exact: true })
  ).toBeVisible()
  await expect(dialog.locator('#trigger-config')).toBeHidden()
  await dialog.getByRole('button', { name: '创建触发器' }).click()
  await expect(dialog.getByText('请填写触发器名称')).toBeVisible()
  await dialog.getByRole('button', { name: '高级配置（JSON）' }).click()
  await expect(dialog.locator('#trigger-config')).toBeVisible()
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(dialog).toBeHidden()

  // 更多操作菜单收敛次要动作
  await row.getByRole('button', { name: `${TRIGGER_NAME} 更多操作` }).click()
  await expect(page.getByRole('menuitem', { name: '停用' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: '编辑' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: '删除' })).toBeVisible()
  await page.keyboard.press('Escape')

  // 触发一次：该触发器为固定输入，无需填写请求内容，直接启动真实运行
  await row.getByRole('button', { name: '触发一次' }).click()
  const fireDialog = page.getByRole('dialog')
  await expect(
    fireDialog.getByText('无需填写请求内容')
  ).toBeVisible()
  await fireDialog.getByRole('button', { name: '触发运行' }).click()
  await expect(page.getByText('已触发运行')).toBeVisible()
  await expect(fireDialog).toBeHidden()

  // 触发记录与最新结果归属开始节点，并可直达执行中心运行详情
  await expect(row.getByText('已受理')).toBeVisible()
  await row.getByRole('link', { name: '查看运行' }).click()
  await expect(page).toHaveURL(/\/executions\?.*runId=/)
  const sheet = page.getByRole('dialog')
  await expect(sheet.getByText('运行详情', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
})

test('能力与分享页展示兼容性并收敛操作为菜单', async ({ page }) => {
  await openPage(page, '/capabilities')
  await expect(
    page.getByRole('heading', { name: '能力与分享' })
  ).toBeVisible()

  const capabilityRow = page
    .locator('[data-testid="capability-row"]')
    .filter({ hasText: CAPABILITY_KEY })
  await expect(capabilityRow).toBeVisible()
  await expect(
    capabilityRow.getByText('与当前发布版本一致')
  ).toBeVisible()
  await expect(capabilityRow.getByText('已开放')).toBeVisible()

  await capabilityRow
    .getByRole('button', { name: `${CAPABILITY_KEY} 更多操作` })
    .click()
  await expect(
    page.getByRole('menuitem', { name: '复制调用地址' })
  ).toBeVisible()
  await expect(
    page.getByRole('menuitem', { name: '查看调用方式' })
  ).toBeVisible()
  await page.getByRole('menuitem', { name: '关闭能力' }).click()
  await expect(page.getByText('能力已关闭')).toBeVisible()
  await expect(capabilityRow.getByText('已关闭')).toBeVisible()

  await capabilityRow
    .getByRole('button', { name: `${CAPABILITY_KEY} 更多操作` })
    .click()
  await page.getByRole('menuitem', { name: '重新开放' }).click()
  await expect(page.getByText('能力已重新开放')).toBeVisible()

  await page.getByRole('tab', { name: /分享与导入/ }).click()
  const shareRow = page
    .locator('[data-testid="share-row"]')
    .filter({ hasText: SHARE_NAME })
  await expect(shareRow).toBeVisible()
  if (shareToken) {
    // Token 在列表中收敛展示，支持一键复制完整值
    await expect(
      shareRow.getByText(`${shareToken.slice(0, 6)}…`)
    ).toBeVisible()
    await expect(
      shareRow.getByRole('button', { name: '复制分享 Token' })
    ).toBeVisible()
  }
  await shareRow.getByRole('button', { name: `${SHARE_NAME} 更多操作` }).click()
  await expect(page.getByRole('menuitem', { name: '复制 Token' })).toBeVisible()
  await expect(
    page.getByRole('menuitem', { name: '导入为新工作流' })
  ).toBeVisible()
  await expect(page.getByRole('menuitem', { name: '撤销分享' })).toBeVisible()
  await page.keyboard.press('Escape')
})

test('工作流列表通过设置弹窗修改运行设置（渐进式披露）', async ({ page }) => {
  await openPage(page, '/workflows')
  await expect(page.getByRole('heading', { name: '工作流' })).toBeVisible()

  const card = page
    .locator('[data-slot="card"]')
    .filter({ hasText: WORKFLOW_NAME })
    .first()
  await expect(card).toBeVisible()
  // 卡片上不再常驻开关与并发选择器
  await expect(card.locator('[role="switch"]')).toHaveCount(0)

  await card.getByRole('button', { name: `${WORKFLOW_NAME} 运行设置` }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('运行设置', { exact: true })).toBeVisible()
  await expect(dialog.locator('#workflow-enabled')).toBeVisible()
  await expect(dialog.locator('#workflow-concurrency')).toBeVisible()

  await dialog.locator('#workflow-concurrency').click()
  await page.getByRole('option', { name: '拒绝并发' }).click()
  await dialog.getByRole('button', { name: '保存设置' }).click()
  await expect(page.getByText('运行设置已更新')).toBeVisible()
  await expect(dialog).toBeHidden()
  await expect(card.getByText('并发：拒绝')).toBeVisible()
})
