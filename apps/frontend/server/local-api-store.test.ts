import assert from 'node:assert/strict'
import test from 'node:test'
import { LocalApiError, LocalApiStore } from './local-api-store'

function buildValidWorkflowPayload(name: string) {
  return {
    name,
    canvas: {
      nodes: [
        { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
        {
          id: 'agent_a',
          kind: 'agent',
          label: 'Agent A',
          position: { x: 240, y: 0 },
        },
        { id: 'end', kind: 'end', label: '结束', position: { x: 480, y: 0 } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'agent_a' },
        { id: 'e2', source: 'agent_a', target: 'end' },
      ],
    },
    business: {
      nodes: {
        start: {
          kind: 'start',
          inputSchema: [{ name: 'topic', type: 'string', required: true }],
        },
        agent_a: {
          kind: 'agent',
          agentCode: 'writer-agent',
          instruction: '请围绕 {{start.topic}} 生成摘要',
          inputs: {},
          outputSchema: [{ name: 'summary', type: 'string', required: true }],
        },
        end: {
          kind: 'end',
          outputs: [{ name: 'summary', value: '{{agent_a.summary}}' }],
        },
      },
    },
  }
}

test('workflow lifecycle: create, validate, publish, run, and dashboard summary', () => {
  const store = new LocalApiStore()

  const emptyDashboard = store.handle('GET', '/api/dashboard', undefined)
  assert.equal(emptyDashboard.status, 200)
  assert.equal(
    (emptyDashboard.body as { workflows: { total: number } }).workflows.total,
    0
  )

  const created = store.handle(
    'POST',
    '/api/workflows',
    buildValidWorkflowPayload('每日简报')
  )
  assert.equal(created.status, 201)
  const workflowId = (created.body as { id: string }).id

  const validation = store.handle(
    'POST',
    `/api/workflows/${workflowId}/validate`,
    {}
  )
  assert.equal(validation.status, 200)
  assert.equal((validation.body as { valid: boolean }).valid, true)

  const published = store.handle(
    'POST',
    `/api/workflows/${workflowId}/publish`,
    {}
  )
  assert.equal(published.status, 201)
  assert.equal((published.body as { version: number }).version, 1)

  const started = store.handle('POST', `/api/workflows/${workflowId}/runs`, {
    input: { topic: 'AI Studio' },
  })
  assert.equal(started.status, 201)
  const runId = (started.body as { runId: string }).runId

  const runView = store.handle('GET', `/api/runs/${runId}`, undefined)
  assert.equal(runView.status, 200)
  assert.equal((runView.body as { status: string }).status, 'COMPLETED')

  const dashboard = store.handle('GET', '/api/dashboard', undefined)
  const summary = dashboard.body as {
    workflows: { total: number; published: number }
    runs: { total: number; completed: number }
  }
  assert.equal(summary.workflows.total, 1)
  assert.equal(summary.workflows.published, 1)
  assert.equal(summary.runs.total, 1)
  assert.equal(summary.runs.completed, 1)
})

test('human task pauses run and completes on submission', () => {
  const store = new LocalApiStore()
  const created = store.handle('POST', '/api/workflows', {
    name: '审批流',
    canvas: {
      nodes: [
        { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
        {
          id: 'human_1',
          kind: 'human',
          label: '人工审批',
          position: { x: 240, y: 0 },
        },
        { id: 'end', kind: 'end', label: '结束', position: { x: 480, y: 0 } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'human_1' },
        { id: 'e2', source: 'human_1', target: 'end' },
      ],
    },
    business: {
      nodes: {
        start: {
          kind: 'start',
          inputSchema: [{ name: 'title', type: 'string', required: true }],
        },
        human_1: {
          kind: 'human',
          title: '确认发布',
          description: '请核对内容',
          assigneeRoles: ['reviewer'],
          outputSchema: [{ name: 'approved', type: 'boolean', required: true }],
        },
        end: {
          kind: 'end',
          outputs: [{ name: 'approved', value: '{{human_1.approved}}' }],
        },
      },
    },
  })
  const workflowId = (created.body as { id: string }).id
  store.handle('POST', `/api/workflows/${workflowId}/publish`, {})

  const started = store.handle('POST', `/api/workflows/${workflowId}/runs`, {
    input: { title: '版本 1.0' },
  })
  const runId = (started.body as { runId: string }).runId

  const pendingTasks = store.handle(
    'GET',
    '/api/human-tasks?status=pending',
    undefined
  )
  const taskList = pendingTasks.body as Array<{ taskId: string; runId: string }>
  assert.equal(taskList.length, 1)
  assert.equal(taskList[0].runId, runId)

  const completed = store.handle(
    'POST',
    `/api/runs/${runId}/human-tasks/${taskList[0].taskId}/complete`,
    { output: { approved: true } }
  )
  assert.equal(completed.status, 200)
  assert.equal((completed.body as { status: string }).status, 'COMPLETED')

  const afterPending = store.handle(
    'GET',
    '/api/human-tasks?status=pending',
    undefined
  )
  assert.equal((afterPending.body as unknown[]).length, 0)
})

test('disabled workflow rejects production runs', () => {
  const store = new LocalApiStore()
  const created = store.handle(
    'POST',
    '/api/workflows',
    buildValidWorkflowPayload('停用测试')
  )
  const workflowId = (created.body as { id: string }).id
  store.handle('POST', `/api/workflows/${workflowId}/publish`, {})
  store.handle('PUT', `/api/workflows/${workflowId}/settings`, {
    enabled: false,
  })

  assert.throws(
    () => {
      store.handle('POST', `/api/workflows/${workflowId}/runs`, {
        input: { topic: 'test' },
      })
    },
    (error: unknown) =>
      error instanceof LocalApiError &&
      error.status === 400 &&
      error.message.includes('WORKFLOW_DISABLED')
  )
})

test('enriched workflow summary, agents catalog, and workflow deletion', () => {
  const store = new LocalApiStore()

  const agentsRes = store.handle('GET', '/api/agents', undefined)
  assert.equal(agentsRes.status, 200)
  const agents = agentsRes.body as Array<{ code: string; name: string }>
  assert.ok(agents.length >= 4)
  assert.ok(agents.some((agent) => agent.code === 'writer-agent'))

  const created = store.handle(
    'POST',
    '/api/workflows',
    buildValidWorkflowPayload('周报编排')
  )
  const workflowId = (created.body as { id: string }).id
  store.handle('POST', `/api/workflows/${workflowId}/publish`, {})
  store.handle('POST', `/api/workflows/${workflowId}/runs`, {
    input: { topic: 'Q4' },
  })

  const listRes = store.handle('GET', '/api/workflows', undefined)
  assert.equal(listRes.status, 200)
  const summaries = listRes.body as Array<{
    id: string
    nodeCount: number
    agentCount: number
    nodePreview: string[]
    lastRunStatus: string | null
  }>
  assert.equal(summaries.length, 1)
  assert.equal(summaries[0].nodeCount, 3)
  assert.equal(summaries[0].agentCount, 1)
  assert.deepEqual(summaries[0].nodePreview, ['开始', 'Agent A', '结束'])
  assert.equal(summaries[0].lastRunStatus, 'COMPLETED')

  const delRes = store.handle('DELETE', `/api/workflows/${workflowId}`, undefined)
  assert.equal(delRes.status, 204)
  const afterDel = store.handle('GET', '/api/workflows', undefined)
  assert.equal((afterDel.body as unknown[]).length, 0)
})

test('progressive run emits live step transitions and produces rich business output', async () => {
  const store = new LocalApiStore({ stepDelayMs: 25 })
  const created = store.handle('POST', '/api/workflows', {
    name: '实时日报流',
    canvas: {
      nodes: [
        { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
        { id: 'agent_a', kind: 'agent', label: '检索助手', position: { x: 240, y: 0 } },
        { id: 'agent_b', kind: 'agent', label: '撰写助手', position: { x: 480, y: 0 } },
        { id: 'end', kind: 'end', label: '结束', position: { x: 720, y: 0 } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'agent_a' },
        { id: 'e2', source: 'agent_a', target: 'agent_b' },
        { id: 'e3', source: 'agent_b', target: 'end' },
      ],
    },
    business: {
      nodes: {
        start: {
          kind: 'start',
          inputSchema: [{ name: 'topic', type: 'string', required: true }],
        },
        agent_a: {
          kind: 'agent',
          agentCode: 'research-agent',
          instruction: '检索核心业务指标',
          inputs: {},
          outputSchema: [],
        },
        agent_b: {
          kind: 'agent',
          agentCode: 'writer-agent',
          instruction: '撰写运营日报',
          inputs: {},
          outputSchema: [],
        },
        end: { kind: 'end', outputs: [] },
      },
    },
  })
  const workflowId = (created.body as { id: string }).id
  store.handle('POST', `/api/workflows/${workflowId}/publish`, {})

  const started = store.handle('POST', `/api/workflows/${workflowId}/runs`, {
    input: { topic: 'Q4 营收复盘' },
  })
  const runId = (started.body as { runId: string }).runId
  const initial = store.getRunView(runId)
  assert.equal(initial.status, 'RUNNING')
  assert.equal(initial.tasks[0].status, 'IN_PROGRESS')
  assert.equal(initial.tasks[1].status, 'SCHEDULED')

  const observedStatuses: string[] = []
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('SSE stream timed out')), 2000)
    const unsub = store.subscribeRun(runId, (snapshot) => {
      observedStatuses.push(snapshot.status)
      if (snapshot.status === 'COMPLETED') {
        clearTimeout(timer)
        unsub()
        resolve()
      }
    })
  })

  const finalRun = store.getRunView(runId)
  assert.equal(finalRun.status, 'COMPLETED')
  assert.ok(observedStatuses.includes('RUNNING'))
  assert.ok(observedStatuses.includes('COMPLETED'))
  assert.ok(
    typeof finalRun.output?.report === 'string' &&
      finalRun.output.report.includes('Q4 营收复盘'),
    'final output should include rich Markdown report'
  )
  assert.ok(Array.isArray(finalRun.output?.metrics), 'final output should include metrics table rows')
  assert.ok(Array.isArray(finalRun.output?.artifacts), 'final output should include artifact links')
})


