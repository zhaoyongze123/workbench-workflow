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
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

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
    page.getByRole('button', { name: '发布', exact: true })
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

  // 还原线性骨架草稿，避免未连接节点影响后续校验/发布/测试用例
  const restored = await request.put(`${API_BASE}/workflows/${workflow.id}`, {
    data: { name: TEST_WORKFLOW_NAME, ...SKELETON, expectedDraftRevision: latest.draftRevision },
  })
  expect(restored.ok()).toBe(true)
})

test('定义页签展示草稿契约并提示未发布', async ({ page }) => {
  await openEditor(page)
  await page.getByRole('tab', { name: '定义' }).click()

  await expect(page.getByText('运行定义', { exact: true })).toBeVisible()
  await expect(
    page.getByText('当前草稿数据（画布与业务配置）')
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

test('校验问题面板区分阻断与风险，并可点击定位节点', async ({ page }) => {
  await openEditor(page)

  await page.getByRole('button', { name: '添加节点' }).click()
  await page.getByRole('menuitem', { name: '条件分支' }).click()
  await page.getByRole('button', { name: '检查' }).click()

  const dialog = page.getByTestId('validation-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('阻断问题', { exact: true })).toBeVisible()
  await expect(dialog.getByText('风险提示', { exact: true })).toBeVisible()
  const firstError = dialog.getByTestId('validation-issue-error').first()
  await expect(firstError).toContainText('未接入主执行路径')
  await firstError.click()

  await expect(dialog).toBeHidden()
  await expect(page.getByText('节点属性')).toBeVisible()
  await expect(page.getByText('condition · condition_1')).toBeVisible()
})

test('控制节点渲染分支与循环出口端口', async ({ page }) => {
  await openEditor(page)

  await page.getByRole('button', { name: '添加节点' }).click()
  await page.getByRole('menuitem', { name: '条件分支' }).click()
  const conditionNode = page.locator('.react-flow__node').filter({ hasText: '条件 4' })
  await expect(conditionNode).toBeVisible()
  await expect(conditionNode.getByText('分支 1', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: '添加节点' }).click()
  await page.getByRole('menuitem', { name: '循环' }).click()
  const loopNode = page.locator('.react-flow__node').filter({ hasText: '循环 5' })
  await expect(loopNode).toBeVisible()
  await expect(loopNode.getByText('循环体', { exact: true })).toBeVisible()
  await expect(loopNode.getByText('退出', { exact: true })).toBeVisible()
})

test('节点复制粘贴与快捷键撤销/重做', async ({ page }) => {
  await openEditor(page)
  await expect(page.locator('.react-flow__node')).toHaveCount(3)

  await page.locator('.react-flow__node').filter({ hasText: 'Agent A' }).click()
  await page.keyboard.press(`${MOD}+d`)
  await expect(page.locator('.react-flow__node')).toHaveCount(4)
  await expect(
    page.locator('.react-flow__node').filter({ hasText: 'Agent A 副本' })
  ).toHaveCount(1)

  await page.keyboard.press(`${MOD}+z`)
  await expect(page.locator('.react-flow__node')).toHaveCount(3)
  await page.keyboard.press(`${MOD}+Shift+z`)
  await expect(page.locator('.react-flow__node')).toHaveCount(4)

  await page.locator('.react-flow__node').filter({ hasText: 'Agent A' }).first().click()
  await page.keyboard.press(`${MOD}+c`)
  await page.keyboard.press(`${MOD}+v`)
  await expect(page.locator('.react-flow__node')).toHaveCount(5)
})

test('自动布局与定位节点可用', async ({ page }) => {
  await openEditor(page)
  const firstNode = page.locator('.react-flow__node').first()
  const styleBefore = await firstNode.getAttribute('style')

  await page.getByTitle('自动布局').click()
  await expect
    .poll(async () => firstNode.getAttribute('style'), { timeout: 5000 })
    .not.toBe(styleBefore)

  await page.getByRole('button', { name: '定位节点' }).click()
  await page
    .getByRole('menuitem')
    .filter({ hasText: 'Agent A' })
    .click()
  await expect(page.locator('#node-label')).toHaveValue('Agent A')
})

test('发布版本历史展示列表并支持回滚', async ({ page, request }) => {
  await openEditor(page)

  await page.getByRole('button', { name: '发布', exact: true }).click()
  await expect(
    page.getByText('已发布 v1（正式运行固定使用该发布版本）')
  ).toBeVisible()
  await page.getByRole('button', { name: '发布', exact: true }).click()
  await expect(
    page.getByText('已发布 v2（正式运行固定使用该发布版本）')
  ).toBeVisible()

  const before = (await (
    await request.get(`${API_BASE}/workflows/${workflow?.id}`)
  ).json()) as WorkflowDraft

  await page.getByRole('tab', { name: '版本' }).click()
  const versionItems = page.getByTestId('version-item')
  await expect(versionItems).toHaveCount(2)
  await expect(
    versionItems.filter({ hasText: 'v2' }).getByText('当前发布版本')
  ).toBeVisible()

  await page.getByRole('button', { name: '回滚到 v1' }).click()
  await page.getByRole('button', { name: '确认回滚到 v1' }).click()
  await expect(page.getByText(/已切换到发布版本 v1/)).toBeVisible()
  await expect(
    page.getByText('已发布 v1', { exact: true }).first()
  ).toBeVisible()
  await expect(
    versionItems.filter({ hasText: 'v1' }).getByText('当前发布版本')
  ).toBeVisible()

  const after = (await (
    await request.get(`${API_BASE}/workflows/${workflow?.id}`)
  ).json()) as WorkflowDraft
  expect(after.draftRevision).toBe(before.draftRevision)
})

test('草稿测试使用独立快照并在运行记录标记为测试', async ({ page }) => {
  test.setTimeout(120000)
  await openEditor(page)

  // 选中节点后测试菜单提供单节点入口；Start 节点不可单独测试
  await page.locator('.react-flow__node').filter({ hasText: 'Agent A' }).click()
  await page.getByRole('button', { name: '测试' }).click()
  await expect(
    page.getByRole('menuitem', { name: /仅测试选中节点：Agent A/ })
  ).toBeVisible()
  await page.getByRole('menuitem', { name: '测试整个草稿' }).click()

  await page.locator('#run-field-topic').fill('E2E 草稿测试主题')
  await page.getByRole('button', { name: '启动测试' }).click()

  await expect(page.getByText(/已启动草稿流程测试/)).toBeVisible()
  await expect(page.getByTestId('test-run-badge').first()).toBeVisible({
    timeout: 30000,
  })
  await expect(page.getByTestId('test-run-badge').first()).toContainText(
    '草稿测试'
  )
  await expect(page.getByText('草稿测试完成')).toBeVisible({ timeout: 90000 })
})

test('人工任务可在运行记录中提交并推进流程', async ({ page, request }) => {
  test.setTimeout(60000)
  const created = await request.post(`${API_BASE}/workflows`, {
    data: {
      name: '[E2E] 人工任务回归',
      canvas: {
        nodes: [
          { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 120 } },
          { id: 'human_1', kind: 'human', label: '人工确认', position: { x: 240, y: 120 } },
          { id: 'end', kind: 'end', label: '结束', position: { x: 480, y: 120 } },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'human_1' },
          { id: 'e2', source: 'human_1', target: 'end' },
        ],
      },
      business: {
        nodes: {
          start: { kind: 'start', inputSchema: [] },
          human_1: {
            kind: 'human',
            title: '人工确认',
            description: '请确认执行',
            assigneeRoles: ['reviewer'],
            outputSchema: [
              { name: 'approved', type: 'boolean', required: true },
            ],
          },
          end: {
            kind: 'end',
            outputs: [
              { name: 'approved', value: '${human_1.output.approved}' },
            ],
          },
        },
      },
    },
  })
  expect(created.ok()).toBe(true)
  const tempWorkflow = (await created.json()) as { id: string }
  try {
    const published = await request.post(
      `${API_BASE}/workflows/${tempWorkflow.id}/publish`
    )
    expect(published.ok()).toBe(true)
    const started = await request.post(
      `${API_BASE}/workflows/${tempWorkflow.id}/runs`,
      { data: { input: {} } }
    )
    expect(started.ok()).toBe(true)
    const run = (await started.json()) as { runId: string }

    await page.goto(`/workflows/${tempWorkflow.id}`)
    await expect(page.locator('.react-flow__node').first()).toBeVisible()
    await page.getByRole('tab', { name: '运行记录' }).click()
    await page.getByRole('button', { name: /human_1/ }).click()
    await expect(page.getByTestId('complete-human-task')).toBeVisible()
    await page.getByTestId('complete-human-task').click()

    await page
      .getByTestId('human-task-output')
      .fill('{"approved":true}')
    await page.getByRole('button', { name: '提交并推进流程' }).click()
    await expect(page.getByText('人工任务已提交，流程继续执行')).toBeVisible()

    await expect
      .poll(
        async () => {
          const response = await request.get(`${API_BASE}/runs/${run.runId}`)
          const data = (await response.json()) as {
            status: string
            output: { approved?: boolean } | null
          }
          return { status: data.status, approved: data.output?.approved }
        },
        { timeout: 15000 }
      )
      .toEqual({ status: 'COMPLETED', approved: true })
  } finally {
    await request.delete(`${API_BASE}/workflows/${tempWorkflow.id}`)
  }
})
