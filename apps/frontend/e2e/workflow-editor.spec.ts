import { expect, test, type Page } from '@playwright/test'

/**
 * 工作流编辑器 E2E（真实后端 + 真实 Conductor，不使用 Mock）。
 *
 * 测试数据治理：
 * - beforeAll 先清理历史残留（名称以 [E2E] 开头的工作流），再创建本次专用工作流；
 * - 所有用例只操作该测试工作流，不读写真实业务工作流；
 * - afterAll 通过删除接口清理，删除失败时用例失败，避免静默留下脏数据。
 */
const API_BASE = process.env.E2E_API_URL ?? 'http://127.0.0.1:3000/api'
const TEST_WORKFLOW_NAME = '[E2E] 工作流编辑器回归'
const TEST_NAME_PREFIX = '[E2E]'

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

/** 与新建工作流页面一致的线性骨架，agent_a 带模板引用用于 badge 用例 */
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

let workflow: WorkflowDraft | null = null
let skipReason: string | null = null

test.beforeAll(async ({ request }) => {
  const health = await request.get(`${API_BASE}/health`).catch(() => null)
  if (!health || !health.ok()) {
    skipReason = `后端未就绪：${API_BASE}/health`
    return
  }

  // 清理上一次异常中断可能留下的测试数据
  const listResponse = await request.get(`${API_BASE}/workflows`)
  if (!listResponse.ok()) {
    skipReason = `读取工作流列表失败：${listResponse.status()}`
    return
  }
  const list = (await listResponse.json()) as { id: string; name: string }[]
  for (const item of list) {
    if (!item.name.startsWith(TEST_NAME_PREFIX)) continue
    const removed = await request.delete(`${API_BASE}/workflows/${item.id}`)
    if (!removed.ok()) {
      skipReason = `清理残留测试工作流失败：${removed.status()}`
      return
    }
  }

  const createResponse = await request.post(`${API_BASE}/workflows`, {
    data: { name: TEST_WORKFLOW_NAME, ...SKELETON },
  })
  if (!createResponse.ok()) {
    skipReason = `创建测试工作流失败：${createResponse.status()}`
    return
  }
  workflow = (await createResponse.json()) as WorkflowDraft
})

test.afterAll(async ({ request }) => {
  if (!workflow) return
  const removed = await request.delete(`${API_BASE}/workflows/${workflow.id}`)
  if (!removed.ok()) {
    throw new Error(`删除测试工作流失败：${removed.status()}`)
  }
})

test.beforeEach(() => {
  test.skip(Boolean(skipReason), skipReason ?? '')
})

async function openEditor(page: Page) {
  if (!workflow) throw new Error('workflow fixture 未初始化')
  await page.goto(`/workflows/${workflow.id}`)
  await expect(page.locator('.react-flow__node').first()).toBeVisible()
}

test('工作流列表展示测试工作流并可进入编辑器', async ({ page }) => {
  if (!workflow) throw new Error('workflow fixture 未初始化')
  await page.goto('/workflows')
  await expect(page.getByRole('heading', { name: '工作流' })).toBeVisible()

  const card = page.getByText(TEST_WORKFLOW_NAME, { exact: true }).first()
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
  await openEditor(page)

  await page.locator('.react-flow__node').filter({ hasText: 'Agent A' }).click()

  await expect(page.getByText('任务指令')).toBeVisible()
  await expect(page.getByText('当前节点可见变量')).toBeVisible()
  await expect(page.locator('[data-template]').first()).toBeVisible()
})

test('变量选择器可搜索并插入变量，可见变量列表显示中文标签', async ({
  page,
}) => {
  await openEditor(page)
  await page.locator('.react-flow__node').filter({ hasText: 'Agent A' }).click()

  const visiblePanel = page.getByTestId('visible-variables')
  await expect(visiblePanel).toContainText('工作流输入.topic')
  await expect(visiblePanel).not.toContainText('${')

  await expect(page.locator('[data-template]')).toHaveCount(1)
  await page.getByTestId('insert-variable-button').first().click()
  await expect(page.getByTestId('variable-picker-panel')).toBeVisible()

  await page.getByRole('textbox', { name: '搜索变量' }).fill('topic')
  await page
    .getByTestId('variable-picker-option')
    .filter({ hasText: '工作流输入.topic' })
    .click()

  await expect(page.locator('[data-template]')).toHaveCount(2)
})

test('条件节点默认使用可视化规则编辑，高级 JSON 可展开折叠', async ({
  page,
}) => {
  await openEditor(page)

  await page.getByRole('button', { name: '添加节点' }).click()
  await page.getByRole('menuitem', { name: '条件分支' }).click()

  const visualEditor = page.getByTestId('visual-condition-editor')
  await expect(visualEditor).toBeVisible()
  await expect(page.locator('.monaco-editor')).toHaveCount(0)

  await visualEditor
    .getByRole('button', { name: '条件', exact: true })
    .click()
  await expect(visualEditor.getByText('条件 2')).toBeVisible()

  await page.getByRole('button', { name: '高级 JSON' }).click()
  await expect(page.locator('.monaco-editor').first()).toBeVisible()

  await page.getByRole('button', { name: '高级 JSON' }).click()
  await expect(visualEditor).toBeVisible()
  await expect(page.locator('.monaco-editor')).toHaveCount(0)
})

test('开始节点展示中文化 SchemaBuilder 与必填/默认值配置', async ({
  page,
}) => {
  await openEditor(page)
  await page.locator('.react-flow__node').filter({ hasText: '开始' }).click()

  await expect(page.getByText('属性名').first()).toBeVisible()
  await expect(page.getByText('默认值（可选）').first()).toBeVisible()
  await expect(page.getByText('添加字段')).toBeVisible()
  const required = page
    .locator('[id^="field-required-"]')
    .first()
  await expect(required).toBeChecked()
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

  const response = await request.get(`${API_BASE}/workflows/${workflow.id}`)
  const latest = (await response.json()) as WorkflowDraft
  expect(latest.draftRevision).toBeGreaterThan(workflow.draftRevision)
})

test('定义页签展示草稿契约并提示未发布', async ({ page }) => {
  await openEditor(page)
  await page.getByRole('tab', { name: '定义' }).click()

  await expect(page.getByText('Conductor 定义', { exact: true })).toBeVisible()
  await expect(
    page.getByText('当前草稿契约数据（Canvas + Business Config）')
  ).toBeVisible()
  await expect(page.getByText(/工作流尚未发布/)).toBeVisible()
  await expect(page.locator('.monaco-editor').first()).toBeVisible()
})

test('运行记录页签对未运行工作流展示明确空态', async ({ page }) => {
  await openEditor(page)
  await page.getByRole('tab', { name: '运行记录' }).click()

  await expect(page.getByRole('heading', { name: '运行记录' })).toBeVisible()
  await expect(page.getByRole('button', { name: '刷新' })).toBeVisible()
  await expect(page.getByText('暂无运行记录', { exact: true })).toBeVisible()
  await expect(
    page.getByText('运行已发布的工作流后，真实执行结果会显示在这里')
  ).toBeVisible()
})
