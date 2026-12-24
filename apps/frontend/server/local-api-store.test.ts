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

test('draft workflow can be exported sanitized and imported as an independent workflow with disabled triggers', () => {
  const store = new LocalApiStore()
  const created = store.handle(
    'POST',
    '/api/workflows',
    buildValidWorkflowPayload('业务日报自动生成')
  )
  const draftId = (created.body as { id: string }).id

  // Add webhook trigger with secret + schedule trigger
  store.handle('POST', `/api/workflows/${draftId}/triggers`, {
    name: 'Webhook 触发',
    type: 'webhook',
    config: { secret: 'super-secret-value', inputMapping: {} },
    enabled: true,
  })
  store.handle('POST', `/api/workflows/${draftId}/triggers`, {
    name: '早间定时',
    type: 'schedule',
    config: { cronExpression: '0 9 * * *', zoneId: 'Asia/Shanghai' },
    enabled: true,
  })

  // Draft (unpublished!) must be exportable
  const exportedRes = store.handle('GET', `/api/workflows/${draftId}/export`, undefined)
  assert.equal(exportedRes.status, 200)
  const doc = exportedRes.body as {
    format: string
    schemaVersion: number
    workflow: { name: string; canvas: unknown; business: unknown }
    triggers: Array<{ name: string; type: string; config: Record<string, unknown> }>
  }
  assert.equal(doc.format, 'workbench-workflow')
  assert.equal(doc.schemaVersion, 1)
  assert.equal(doc.workflow.name, '业务日报自动生成')
  assert.equal(doc.triggers.length, 2)
  const webhookTrigger = doc.triggers.find((t) => t.type === 'webhook')
  assert.ok(webhookTrigger)
  assert.equal('secret' in webhookTrigger.config, false)

  // Import creates a brand-new workflow without overwriting original, and disables triggers
  const importedRes = store.handle('POST', '/api/workflows/import', doc)
  assert.equal(importedRes.status, 201)
  const imported = importedRes.body as {
    workflow: { id: string; name: string; publishedVersion: number | null }
    triggers: Array<{ id: string; type: string; enabled: boolean }>
    warnings: Array<{ code: string }>
  }
  assert.notEqual(imported.workflow.id, draftId)
  assert.equal(imported.workflow.name, '业务日报自动生成（导入）')
  assert.equal(imported.workflow.publishedVersion, null)
  assert.equal(imported.triggers.length, 2)
  assert.ok(imported.triggers.every((t) => t.enabled === false))
  assert.ok(imported.warnings.some((w) => w.code === 'TRIGGER_DISABLED_BY_DEFAULT'))
  assert.ok(imported.warnings.some((w) => w.code === 'TRIGGER_SECRET_REQUIRED'))

  // Legacy share endpoints are completely removed
  assert.throws(
    () => store.handle('GET', '/api/shares', undefined),
    (error: unknown) => error instanceof LocalApiError && error.status === 404
  )
})

test('capability compatibility check detects compatible upgrades and blocks breaking schema changes', () => {
  const store = new LocalApiStore()
  const payload = buildValidWorkflowPayload('对外分析流程')
  const created = store.handle('POST', '/api/workflows', payload)
  const workflowId = (created.body as { id: string }).id
  store.handle('POST', `/api/workflows/${workflowId}/publish`, {})

  const capRes = store.handle('POST', `/api/workflows/${workflowId}/capabilities`, {
    key: 'daily-analysis',
  })
  assert.equal(capRes.status, 201)
  const capId = (capRes.body as { id: string }).id

  // Compatible v2: add optional input field
  store.handle('PUT', `/api/workflows/${workflowId}`, {
    canvas: payload.canvas,
    business: {
      nodes: {
        ...payload.business.nodes,
        start: {
          kind: 'start',
          inputSchema: [
            { name: 'topic', type: 'string', required: true },
            { name: 'region', type: 'string', required: false },
          ],
        },
      },
    },
  })
  store.handle('POST', `/api/workflows/${workflowId}/publish`, {})

  const compatV2 = store.handle('GET', `/api/capabilities/${capId}/compatibility`, undefined)
  assert.equal((compatV2.body as { compatible: boolean; needsUpgrade: boolean }).compatible, true)
  assert.equal((compatV2.body as { needsUpgrade: boolean }).needsUpgrade, true)

  const upgraded = store.handle('POST', `/api/capabilities/${capId}/upgrade`, {})
  assert.equal(upgraded.status, 200)
  assert.equal((upgraded.body as { version: number }).version, 2)

  // Breaking v3: remove required input field `topic`
  store.handle('PUT', `/api/workflows/${workflowId}`, {
    canvas: payload.canvas,
    business: {
      nodes: {
        ...payload.business.nodes,
        start: {
          kind: 'start',
          inputSchema: [{ name: 'region', type: 'string', required: false }],
        },
        agent_a: {
          ...payload.business.nodes.agent_a,
          instruction: '直接生成通用摘要',
        },
      },
    },
  })
  store.handle('POST', `/api/workflows/${workflowId}/publish`, {})

  const compatV3 = store.handle('GET', `/api/capabilities/${capId}/compatibility`, undefined)
  assert.equal((compatV3.body as { compatible: boolean }).compatible, false)
  assert.ok((compatV3.body as { differences: string[] }).differences.length > 0)

  assert.throws(
    () => store.handle('POST', `/api/capabilities/${capId}/upgrade`, {}),
    (error: unknown) =>
      error instanceof LocalApiError &&
      error.status === 400 &&
      error.code === 'CAPABILITY_INCOMPATIBLE'
  )
})

function buildPricingReviewLoopPayload() {
  return {
    name: '报价计算与合规审核闭环循环',
    canvas: {
      nodes: [
        { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 120 } },
        { id: 'loop_review', kind: 'loop', label: '计算审核循环', position: { x: 260, y: 80 } },
        { id: 'calc_agent', kind: 'agent', label: '报价计算 Agent', position: { x: 40, y: 70 }, parentId: 'loop_review' },
        { id: 'review_agent', kind: 'agent', label: '合规审核 Agent', position: { x: 300, y: 70 }, parentId: 'loop_review' },
        { id: 'approval_agent', kind: 'agent', label: '后续审批通知 Agent', position: { x: 640, y: 120 } },
        { id: 'end', kind: 'end', label: '结束', position: { x: 900, y: 120 } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'loop_review' },
        { id: 'e_body', source: 'loop_review', target: 'calc_agent', sourceHandle: 'body' },
        { id: 'e_inner', source: 'calc_agent', target: 'review_agent' },
        { id: 'e_back', source: 'review_agent', target: 'loop_review' },
        { id: 'e2', source: 'loop_review', target: 'approval_agent', sourceHandle: 'next' },
        { id: 'e3', source: 'approval_agent', target: 'end' },
      ],
    },
    business: {
      nodes: {
        start: {
          kind: 'start',
          inputSchema: [
            { name: 'basePrice', type: 'number', required: true },
            { name: 'costPrice', type: 'number', required: true },
            { name: 'targetDiscount', type: 'number', required: true },
            { name: 'minMargin', type: 'number', required: true },
            { name: 'adjustStep', type: 'number', required: false },
          ],
        },
        loop_review: {
          kind: 'loop',
          mode: 'condition',
          maxIterations: 3,
          onMaxIterationsExceeded: 'fail',
          variables: [
            {
              name: 'currentDiscount',
              label: '当前折扣率',
              type: 'number',
              initialValue: '${workflow.input.targetDiscount}',
              updateValue: '${calc_agent.output.appliedDiscount}',
            },
            {
              name: 'prevResult',
              label: '上一轮计算结果',
              type: 'string',
              initialValue: '',
              updateValue: '${calc_agent.output.summary}',
            },
            {
              name: 'reviewFeedback',
              label: '上一轮审核意见',
              type: 'string',
              initialValue: '',
              updateValue: '${review_agent.output.feedback}',
            },
          ],
          exitCondition: {
            combinator: 'all',
            conditions: [
              {
                left: { kind: 'nodeOutput', nodeId: 'review_agent', path: ['passed'] },
                operator: 'eq',
                right: { kind: 'literal', value: true },
              },
            ],
          },
          outputMappings: [
            {
              name: 'finalPrice',
              label: '最终核定报价',
              type: 'number',
              value: '${calc_agent.output.finalPrice}',
            },
            {
              name: 'grossMargin',
              label: '最终毛利率',
              type: 'number',
              value: '${calc_agent.output.grossMargin}',
            },
            {
              name: 'reviewComment',
              label: '审核结论',
              type: 'string',
              value: '${review_agent.output.feedback}',
            },
          ],
        },
        calc_agent: {
          kind: 'agent',
          agentCode: 'pricing-calc-agent',
          instruction: '结合基础价、成本与上一轮审核意见 ${loop_review.vars.reviewFeedback} 计算报价方案',
          inputs: {
            basePrice: '${workflow.input.basePrice}',
            costPrice: '${workflow.input.costPrice}',
            currentDiscount: '${loop_review.vars.currentDiscount}',
            minMargin: '${workflow.input.minMargin}',
            adjustStep: '${workflow.input.adjustStep}',
            prevResult: '${loop_review.vars.prevResult}',
            reviewFeedback: '${loop_review.vars.reviewFeedback}',
          },
          outputSchema: [
            { name: 'finalPrice', type: 'number', required: true },
            { name: 'grossMargin', type: 'number', required: true },
            { name: 'appliedDiscount', type: 'number', required: true },
            { name: 'summary', type: 'string', required: true },
          ],
        },
        review_agent: {
          kind: 'agent',
          agentCode: 'risk-reviewer',
          instruction: '审核本轮报价 ${calc_agent.output.finalPrice} 与毛利率 ${calc_agent.output.grossMargin}',
          inputs: {
            finalPrice: '${calc_agent.output.finalPrice}',
            grossMargin: '${calc_agent.output.grossMargin}',
            minMargin: '${workflow.input.minMargin}',
            summary: '${calc_agent.output.summary}',
          },
          outputSchema: [
            { name: 'passed', type: 'boolean', required: true },
            { name: 'feedback', type: 'string', required: true },
          ],
        },
        approval_agent: {
          kind: 'agent',
          agentCode: 'ops-reporter',
          instruction: '生成审批单：最终报价 ${loop_review.output.finalPrice}，审核结论 ${loop_review.output.reviewComment}',
          inputs: {
            finalPrice: '${loop_review.output.finalPrice}',
            grossMargin: '${loop_review.output.grossMargin}',
            reviewComment: '${loop_review.output.reviewComment}',
          },
          outputSchema: [
            { name: 'summary', type: 'string', required: true },
          ],
        },
        end: {
          kind: 'end',
          outputs: [
            { name: 'finalPrice', value: '${loop_review.output.finalPrice}' },
            { name: 'grossMargin', value: '${loop_review.output.grossMargin}' },
            { name: 'reviewComment', value: '${loop_review.output.reviewComment}' },
            { name: 'approvalSummary', value: '${approval_agent.output.summary}' },
          ],
        },
      },
    },
  }
}

test('multi-agent dynamic conditional loop executes all 3 business scenarios cleanly', () => {
  const store = new LocalApiStore()
  const created = store.handle('POST', '/api/workflows', buildPricingReviewLoopPayload())
  assert.equal(created.status, 201)
  const workflowId = (created.body as { id: string }).id

  const validation = store.handle('POST', `/api/workflows/${workflowId}/validate`, {})
  assert.equal(validation.status, 200)
  assert.equal((validation.body as { valid: boolean }).valid, true, JSON.stringify(validation.body))

  const published = store.handle('POST', `/api/workflows/${workflowId}/publish`, {})
  assert.equal(published.status, 201)

  // Scenario 1: Pass on Round 1 (base=100000, cost=60000, discount=0.1 => price=90000, margin=0.3333 >= 0.25)
  const run1Start = store.handle('POST', `/api/workflows/${workflowId}/runs`, {
    input: { basePrice: 100000, costPrice: 60000, targetDiscount: 0.1, minMargin: 0.25, adjustStep: 0.08 },
  })
  const run1 = store.handle('GET', `/api/runs/${(run1Start.body as { runId: string }).runId}`, undefined).body as {
    status: string
    output: Record<string, unknown> | null
    tasks: Array<{ referenceTaskName: string; taskType: string; iteration: number | null; inputData: Record<string, unknown>; outputData: Record<string, unknown> | null }>
  }
  assert.equal(run1.status, 'COMPLETED')
  const run1Calcs = run1.tasks.filter((t) => t.referenceTaskName === 'calc_agent')
  const run1Reviews = run1.tasks.filter((t) => t.referenceTaskName === 'review_agent')
  assert.equal(run1Calcs.length, 1)
  assert.equal(run1Reviews.length, 1)
  assert.equal(run1Reviews[0].outputData?.passed, true)
  assert.equal(run1.tasks.some((t) => t.referenceTaskName === 'approval_agent'), true)
  assert.equal(run1.output?.finalPrice, 90000)

  // Scenario 2: Fail Round 1 -> Receive feedback & prevResult in Round 2 -> Pass Round 2
  // Round 1: base=100000, cost=65000, discount=0.22 => price=78000, margin=0.1667 < 0.22 (FAIL)
  // Round 2: feedback non-empty => discount reduced by adjustStep 0.1 => 0.12 => price=88000, margin=0.2614 >= 0.22 (PASS)
  const run2Start = store.handle('POST', `/api/workflows/${workflowId}/runs`, {
    input: { basePrice: 100000, costPrice: 65000, targetDiscount: 0.22, minMargin: 0.22, adjustStep: 0.1 },
  })
  const run2 = store.handle('GET', `/api/runs/${(run2Start.body as { runId: string }).runId}`, undefined).body as {
    status: string
    output: Record<string, unknown> | null
    tasks: Array<{ referenceTaskName: string; taskType: string; iteration: number | null; inputData: Record<string, unknown>; outputData: Record<string, unknown> | null }>
  }
  assert.equal(run2.status, 'COMPLETED')
  const run2Calcs = run2.tasks.filter((t) => t.referenceTaskName === 'calc_agent')
  const run2Reviews = run2.tasks.filter((t) => t.referenceTaskName === 'review_agent')
  assert.equal(run2Calcs.length, 2)
  assert.equal(run2Reviews.length, 2)
  assert.equal(run2Reviews[0].outputData?.passed, false)
  assert.equal(run2Reviews[1].outputData?.passed, true)
  // Verify cross-iteration variable passing into Round 2 calc_agent!
  const round2CalcInputs = run2Calcs[1].inputData.inputs as Record<string, unknown>
  assert.ok(typeof round2CalcInputs.reviewFeedback === 'string' && round2CalcInputs.reviewFeedback.length > 0)
  assert.ok(typeof round2CalcInputs.prevResult === 'string' && round2CalcInputs.prevResult.length > 0)
  assert.equal(run2.output?.finalPrice, 88000)
  assert.equal(run2.tasks.some((t) => t.referenceTaskName === 'approval_agent'), true)

  // Scenario 3: Reach maxIterations=3 still failing -> TERMINATE(FAILED), approval_agent MUST NOT run
  const run3Start = store.handle('POST', `/api/workflows/${workflowId}/runs`, {
    input: { basePrice: 100000, costPrice: 88000, targetDiscount: 0.18, minMargin: 0.25, adjustStep: 0.05 },
  })
  const run3 = store.handle('GET', `/api/runs/${(run3Start.body as { runId: string }).runId}`, undefined).body as {
    status: string
    reasonForIncompletion: string | null
    tasks: Array<{ referenceTaskName: string; taskType: string; iteration: number | null; outputData: Record<string, unknown> | null }>
  }
  assert.equal(run3.status, 'FAILED')
  assert.ok(run3.reasonForIncompletion && run3.reasonForIncompletion.includes('最大'))
  assert.equal(run3.tasks.filter((t) => t.referenceTaskName === 'calc_agent').length, 3)
  assert.equal(run3.tasks.filter((t) => t.referenceTaskName === 'review_agent').length, 3)
  assert.equal(run3.tasks.some((t) => t.taskType === 'TERMINATE'), true)
  assert.equal(run3.tasks.some((t) => t.referenceTaskName === 'approval_agent'), false)
})

test('parallel join outputMappings, condition branch normalization, and human schema + rejection routing', () => {
  const store = new LocalApiStore()
  const created = store.handle('POST', '/api/workflows', {
    name: '并行汇聚与人工审批路由测试',
    canvas: {
      nodes: [
        { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 120 } },
        { id: 'fork_node', kind: 'parallel', label: '并行分发', position: { x: 200, y: 120 } },
        { id: 'branch_a', kind: 'agent', label: '市场分析', position: { x: 420, y: 40 } },
        { id: 'branch_b', kind: 'agent', label: '风险评估', position: { x: 420, y: 200 } },
        { id: 'join_node', kind: 'join', label: '结果汇聚', position: { x: 640, y: 120 } },
        { id: 'human_approve', kind: 'human', label: '主管审批', position: { x: 860, y: 120 } },
        { id: 'cond_approve', kind: 'condition', label: '审批分流', position: { x: 1080, y: 120 } },
        { id: 'publish_agent', kind: 'agent', label: '正式发布', position: { x: 1320, y: 40 } },
        { id: 'reject_agent', kind: 'agent', label: '驳回通知', position: { x: 1320, y: 200 } },
        { id: 'end', kind: 'end', label: '结束', position: { x: 1560, y: 120 } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'fork_node' },
        { id: 'e2', source: 'fork_node', target: 'branch_a' },
        { id: 'e3', source: 'fork_node', target: 'branch_b' },
        { id: 'e4', source: 'branch_a', target: 'join_node' },
        { id: 'e5', source: 'branch_b', target: 'join_node' },
        { id: 'e6', source: 'join_node', target: 'human_approve' },
        { id: 'e7', source: 'human_approve', target: 'cond_approve' },
        { id: 'e8', source: 'cond_approve', target: 'publish_agent', sourceHandle: 'approved_branch' },
        { id: 'e9', source: 'cond_approve', target: 'reject_agent', sourceHandle: 'default' },
        { id: 'e10', source: 'publish_agent', target: 'end' },
        { id: 'e11', source: 'reject_agent', target: 'end' },
      ],
    },
    business: {
      nodes: {
        start: {
          kind: 'start',
          inputSchema: [{ name: 'topic', type: 'string', required: true }],
        },
        fork_node: { kind: 'parallel' },
        branch_a: {
          kind: 'agent',
          agentCode: 'data-analyst',
          instruction: '分析 ${workflow.input.topic}',
          outputSchema: [{ name: 'summary', type: 'string', required: true }],
        },
        branch_b: {
          kind: 'agent',
          agentCode: 'risk-reviewer',
          instruction: '评估 ${workflow.input.topic} 风险',
          outputSchema: [{ name: 'summary', type: 'string', required: true }],
        },
        join_node: {
          kind: 'join',
          outputMappings: [
            { name: 'marketReport', label: '市场报告', type: 'string', value: '${branch_a.output.summary}' },
            { name: 'riskReport', label: '风险报告', type: 'string', value: '${branch_b.output.summary}' },
          ],
        },
        human_approve: {
          kind: 'human',
          mode: 'approval',
          title: '发布前终审',
          assigneeRoles: ['reviewer'],
          assigneeUsers: ['u_lead'],
          outputSchema: [
            { name: 'approved', type: 'boolean', required: true },
            { name: 'comment', type: 'string', required: false },
          ],
        },
        cond_approve: {
          kind: 'condition',
          defaultBranchId: 'default',
          branches: [
            {
              id: 'approved_branch',
              label: '审批通过',
              rule: {
                combinator: 'all',
                conditions: [
                  {
                    left: { kind: 'nodeOutput', nodeId: 'human_approve', path: ['approved'] },
                    operator: 'eq',
                    right: { kind: 'literal', value: true },
                  },
                ],
              },
              outputMappings: [
                { name: 'decisionNote', label: '决策结果', type: 'string', value: '${publish_agent.output.summary}' },
              ],
            },
            {
              id: 'default',
              label: '驳回或默认',
              rule: {
                combinator: 'all',
                conditions: [
                  {
                    left: { kind: 'literal', value: true },
                    operator: 'eq',
                    right: { kind: 'literal', value: true },
                  },
                ],
              },
              outputMappings: [
                { name: 'decisionNote', label: '决策结果', type: 'string', value: '${reject_agent.output.summary}' },
              ],
            },
          ],
          outputSchema: [
            { name: 'decisionNote', type: 'string', required: false },
          ],
        },
        publish_agent: {
          kind: 'agent',
          agentCode: 'ops-reporter',
          instruction: '发布 ${join_node.output.marketReport}',
          outputSchema: [{ name: 'summary', type: 'string', required: true }],
        },
        reject_agent: {
          kind: 'agent',
          agentCode: 'ops-reporter',
          instruction: '通知驳回原因：${human_approve.output.comment}',
          outputSchema: [{ name: 'summary', type: 'string', required: true }],
        },
        end: {
          kind: 'end',
          outputs: [
            { name: 'marketReport', value: '${join_node.output.marketReport}' },
            { name: 'decisionNote', value: '${cond_approve.output.decisionNote}' },
          ],
        },
      },
    },
  })
  assert.equal(created.status, 201)
  const workflowId = (created.body as { id: string }).id
  store.handle('POST', `/api/workflows/${workflowId}/publish`, {})

  const started = store.handle('POST', `/api/workflows/${workflowId}/runs`, {
    input: { topic: '春季新品上线' },
  })
  const runId = (started.body as { runId: string }).runId
  const pausedRun = store.handle('GET', `/api/runs/${runId}`, undefined).body as {
    status: string
    tasks: Array<{ taskId: string; taskType: string; nodeId: string; status: string }>
  }
  assert.equal(pausedRun.status, 'RUNNING')
  const humanTask = pausedRun.tasks.find((t) => t.taskType === 'HUMAN' && t.status === 'IN_PROGRESS')
  assert.ok(humanTask)

  // Invalid human payload (missing required boolean `approved`) MUST be rejected with 400
  assert.throws(
    () =>
      store.handle('POST', `/api/runs/${runId}/human-tasks/${humanTask.taskId}/complete`, {
        output: { comment: '缺少审批结论' },
      }),
    (error: unknown) =>
      error instanceof LocalApiError &&
      error.status === 400 &&
      error.code === 'HUMAN_TASK_OUTPUT_SCHEMA_MISMATCH'
  )

  // Submit approved: false -> MUST route to reject_agent and NEVER execute publish_agent
  const completedRes = store.handle(
    'POST',
    `/api/runs/${runId}/human-tasks/${humanTask.taskId}/complete`,
    { output: { approved: false, comment: '风险尚未消除，暂缓发布' } },
    { 'x-workbench-user-id': 'u_lead', 'x-workbench-user-name': '张主管' }
  )
  assert.equal(completedRes.status, 200)
  const finalRun = completedRes.body as {
    status: string
    output: Record<string, unknown> | null
    tasks: Array<{ referenceTaskName: string; taskType: string; outputData: Record<string, unknown> | null }>
  }
  assert.equal(finalRun.status, 'COMPLETED')
  assert.equal(finalRun.tasks.some((t) => t.referenceTaskName === 'reject_agent'), true)
  assert.equal(finalRun.tasks.some((t) => t.referenceTaskName === 'publish_agent'), false)
  assert.ok(typeof finalRun.output?.marketReport === 'string' && finalRun.output.marketReport.length > 0)
  assert.ok(typeof finalRun.output?.decisionNote === 'string' && finalRun.output.decisionNote.length > 0)
  const completedHuman = finalRun.tasks.find((t) => t.referenceTaskName === 'human_approve')
  assert.equal((completedHuman?.outputData?._audit as { handlerId?: string })?.handlerId, 'u_lead')
})

test('workbench SDK manifest and capability readiness matrix endpoints respond truthfully', () => {
  const store = new LocalApiStore()
  const manifestRes = store.handle('GET', '/api/workbench/manifest', undefined)
  assert.equal(manifestRes.status, 200)
  const manifest = manifestRes.body as { appId: string; scopes: unknown[]; openApis: unknown[] }
  assert.equal(manifest.appId, 'workbench-workflow')
  assert.ok(manifest.scopes.length >= 4)
  assert.ok(manifest.openApis.length >= 4)

  const statusRes = store.handle('GET', '/api/workbench/status', undefined)
  assert.equal(statusRes.status, 200)
  const status = statusRes.body as {
    sdkPackage: string
    capabilities: Array<{ key: string; status: string }>
  }
  assert.equal(status.sdkPackage, '@basilos-ai/workbench-sdk')
  assert.equal(status.capabilities.some((c) => c.key === 'sso.verify' && c.status === 'available'), true)
  assert.equal(status.capabilities.some((c) => c.key === 'agent.list' && c.status === 'unsupported'), true)
})




