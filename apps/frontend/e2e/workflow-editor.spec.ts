import { expect, test, type Page } from '@playwright/test'

/**
 * 工作流编辑器 E2E（真实后端 + 真实 Conductor 数据，不使用 Mock）。
 *
 * 数据策略：
 * - 只读取已有工作流，不新建（后端暂无删除接口，新建会留下脏数据）；
 * - 保存草稿用例会真实写入一次，并在 afterAll 用原始 canvas/business 还原内容；
 * - draftRevision 会因保存而增大，属于本地开发数据的可接受副作用。
 */
const API_BASE = process.env.E2E_API_URL ?? 'http://127.0.0.1:3000/api'

type WorkflowNode = { id: string; kind: string; label: string }

type WorkflowBusinessNode = {
  kind: string
  instruction?: string
}

type WorkflowDraft = {
  id: string
  name: string
  draftRevision: number
  publishedVersion: number | null
  canvas: { nodes: WorkflowNode[]; edges: unknown[] }
  business: { nodes: Record<string, WorkflowBusinessNode> }
}

let workflow: WorkflowDraft | null = null
let skipReason: string | null = null
let draftTouched = false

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
  const list = (await listResponse.json()) as { id: string }[]
  if (list.length === 0) {
    skipReason = '当前环境没有工作流，请先在工作流列表页创建'
    return
  }

  const detailResponse = await request.get(
    `${API_BASE}/workflows/${list[0].id}`
  )
  if (!detailResponse.ok()) {
    skipReason = `读取工作流详情失败：${detailResponse.status()}`
    return
  }
  workflow = (await detailResponse.json()) as WorkflowDraft
})

test.afterAll(async ({ request }) => {
  // 还原被保存用例修改的草稿内容，避免污染真实工作流
  if (!workflow || !draftTouched) return
  await request.put(`${API_BASE}/workflows/${workflow.id}`, {
    data: {
      name: workflow.name,
      canvas: workflow.canvas,
      business: workflow.business,
    },
  })
})

test.beforeEach(() => {
  test.skip(Boolean(skipReason), skipReason ?? '')
})

async function openEditor(page: Page) {
  if (!workflow) throw new Error('workflow fixture 未初始化')
  await page.goto(`/workflows/${workflow.id}`)
  await expect(page.locator('.react-flow__node').first()).toBeVisible()
}

test('工作流列表展示真实工作流并可进入编辑器', async ({ page }) => {
  if (!workflow) throw new Error('workflow fixture 未初始化')
  await page.goto('/workflows')
  await expect(page.getByRole('heading', { name: '工作流' })).toBeVisible()

  const card = page.getByText(workflow.name, { exact: true }).first()
  await expect(card).toBeVisible()
  await card.click()

  await expect(page).toHaveURL(new RegExp(`/workflows/${workflow.id}$`))
  await expect(page.locator('.react-flow__node')).toHaveCount(
    workflow.canvas.nodes.length
  )
})

test('编辑器展示工具栏、画布节点与三个页签', async ({ page }) => {
  if (!workflow) throw new Error('workflow fixture 未初始化')
  await openEditor(page)

  await expect(page.getByRole('button', { name: '添加节点' })).toBeVisible()
  await expect(page.getByRole('button', { name: '保存草稿' })).toBeVisible()
  await expect(
    page.getByRole('button', { name: '发布到 Conductor' })
  ).toBeVisible()
  await expect(page.getByRole('tab', { name: '属性' })).toBeVisible()
  await expect(page.getByRole('tab', { name: '运行记录' })).toBeVisible()
  await expect(page.getByRole('tab', { name: '定义' })).toBeVisible()

  for (const node of workflow.canvas.nodes) {
    await expect(
      page.locator('.react-flow__node').filter({ hasText: node.label })
    ).toHaveCount(1)
  }
})

test('选择 Agent 节点显示模板 badge 与可见变量', async ({ page }) => {
  if (!workflow) throw new Error('workflow fixture 未初始化')

  const agentNode = workflow.canvas.nodes.find((node) => {
    const config = workflow?.business.nodes[node.id]
    return config?.kind === 'agent' && (config.instruction ?? '').includes('${')
  })
  test.skip(!agentNode, '当前工作流没有带模板引用的 Agent 节点')

  await openEditor(page)
  await page
    .locator('.react-flow__node')
    .filter({ hasText: agentNode!.label })
    .click()

  await expect(page.getByText('任务指令')).toBeVisible()
  await expect(page.getByText('当前节点可见变量')).toBeVisible()
  await expect(page.locator('[data-template]').first()).toBeVisible()
})

test('添加节点后可通过撤销恢复', async ({ page }) => {
  await openEditor(page)
  const before = await page.locator('.react-flow__node').count()

  await page.getByRole('button', { name: '添加节点' }).click()
  await page.getByRole('menuitem', { name: 'Agent 节点' }).click()
  await expect(page.locator('.react-flow__node')).toHaveCount(before + 1)

  await page.getByTitle('撤销').click()
  await expect(page.locator('.react-flow__node')).toHaveCount(before)

  await page.getByTitle('重做').click()
  await expect(page.locator('.react-flow__node')).toHaveCount(before + 1)
})

test('保存草稿后未保存标记消失且 revision 增加', async ({ page, request }) => {
  if (!workflow) throw new Error('workflow fixture 未初始化')
  await openEditor(page)

  await page.getByRole('button', { name: '添加节点' }).click()
  await page.getByRole('menuitem', { name: 'Agent 节点' }).click()
  await expect(page.locator('[data-testid=unsaved-indicator]')).toBeVisible()

  await page.getByRole('button', { name: '保存草稿' }).click()
  await expect(page.getByText(/草稿已保存/)).toBeVisible()
  await expect(page.locator('[data-testid=unsaved-indicator]')).toHaveCount(0)
  draftTouched = true

  const response = await request.get(`${API_BASE}/workflows/${workflow.id}`)
  const latest = (await response.json()) as WorkflowDraft
  expect(latest.draftRevision).toBeGreaterThan(workflow.draftRevision)
})

test('定义页签展示真实 Conductor 定义与草稿契约', async ({ page }) => {
  if (!workflow) throw new Error('workflow fixture 未初始化')
  await openEditor(page)

  await page.getByRole('tab', { name: '定义' }).click()
  await expect(page.getByText('Conductor 定义', { exact: true })).toBeVisible()
  await expect(
    page.getByText('当前草稿契约数据（Canvas + Business Config）')
  ).toBeVisible()

  if (workflow.publishedVersion !== null) {
    await expect(page.locator('.monaco-editor').first()).toBeVisible()
  }
})

test('运行记录页签展示真实运行或明确空态', async ({ page }) => {
  await openEditor(page)
  await page.getByRole('tab', { name: '运行记录' }).click()

  await expect(page.getByRole('heading', { name: '运行记录' })).toBeVisible()
  await expect(page.getByRole('button', { name: '刷新' })).toBeVisible()

  // 运行记录通过接口异步加载，先等待“有记录”或“空态”任一出现
  const runCard = page.getByText(/Run #/)
  const emptyState = page.getByText('暂无运行记录', { exact: true })
  await expect(runCard.first().or(emptyState)).toBeVisible()

  if (await emptyState.isVisible()) {
    await expect(
      page.getByText('运行已发布的工作流后，真实执行结果会显示在这里')
    ).toBeVisible()
  } else {
    await expect(page.getByText(/个步骤/).first()).toBeVisible()
  }
})
