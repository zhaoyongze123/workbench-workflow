import type {
  EditorCanvasDocument,
  WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts'
import { buildSkeletonDraft } from '../default-skeleton'
import { computeDagreLayout } from './dagre-layout'

export type WorkflowScenarioId =
  | 'daily-report'
  | 'parallel-research'
  | 'content-approval'
  | 'ticket-triage'
  | 'quality-loop'
  | 'blank'

export type WorkflowScenarioIconKey =
  | 'file-text'
  | 'git-fork'
  | 'user-check'
  | 'git-branch'
  | 'repeat'
  | 'sparkles'

export interface WorkflowScenarioPreset {
  id: WorkflowScenarioId
  name: string
  defaultWorkflowName: string
  category: string
  patternLabel: string
  stepsPreview: string[]
  icon: WorkflowScenarioIconKey
  readyToPublish: boolean
  buildDraft: () => {
    canvas: EditorCanvasDocument
    business: WorkbenchBusinessConfig
  }
}

function layoutDraft(
  canvas: EditorCanvasDocument,
  business: WorkbenchBusinessConfig
): { canvas: EditorCanvasDocument; business: WorkbenchBusinessConfig } {
  const positions = computeDagreLayout(canvas)
  const nodes = canvas.nodes.map((node) => ({
    ...node,
    position: positions.get(node.id) ?? node.position,
  }))
  return {
    canvas: {
      ...canvas,
      nodes,
    },
    business,
  }
}

function buildDailyReportDraft() {
  const canvas: EditorCanvasDocument = {
    nodes: [
      { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
      {
        id: 'analyze_metrics',
        kind: 'agent',
        label: '指标归因',
        position: { x: 320, y: 0 },
      },
      {
        id: 'draft_report',
        kind: 'agent',
        label: '撰写报告',
        position: { x: 640, y: 0 },
      },
      {
        id: 'review_report',
        kind: 'agent',
        label: '质量审核',
        position: { x: 960, y: 0 },
      },
      { id: 'end', kind: 'end', label: '结束', position: { x: 1280, y: 0 } },
    ],
    edges: [
      { id: 'e_start_analyze', source: 'start', target: 'analyze_metrics' },
      {
        id: 'e_analyze_draft',
        source: 'analyze_metrics',
        target: 'draft_report',
      },
      {
        id: 'e_draft_review',
        source: 'draft_report',
        target: 'review_report',
      },
      { id: 'e_review_end', source: 'review_report', target: 'end' },
    ],
  }

  const business: WorkbenchBusinessConfig = {
    nodes: {
      start: {
        kind: 'start',
        inputSchema: [
          {
            name: 'topic',
            type: 'string',
            required: true,
            description: '汇报主题',
          },
          {
            name: 'period',
            type: 'string',
            required: false,
            description: '统计周期',
          },
        ],
      },
      analyze_metrics: {
        kind: 'agent',
        agentCode: 'analyst-agent',
        instruction:
          '围绕「${workflow.input.topic}」（周期：${workflow.input.period}）拆解核心指标变化、定位异常波动并提炼归因要点。',
        inputs: {},
        outputSchema: [
          {
            name: 'insights',
            type: 'string',
            required: true,
            description: '指标归因结论',
          },
          {
            name: 'risks',
            type: 'string',
            required: false,
            description: '重点风险提示',
          },
        ],
      },
      draft_report: {
        kind: 'agent',
        agentCode: 'writer-agent',
        instruction:
          '结合归因结论撰写面向管理层的「${workflow.input.topic}」结构化汇报：\n核心结论：${analyze_metrics.output.insights}\n风险项：${analyze_metrics.output.risks}',
        inputs: {},
        outputSchema: [
          {
            name: 'markdown',
            type: 'string',
            required: true,
            description: '汇报正文',
          },
        ],
      },
      review_report: {
        kind: 'agent',
        agentCode: 'reviewer-agent',
        instruction:
          '核对以下汇报的数据口径、逻辑闭环与表达精炼度，输出可直接发送的终稿：\n${draft_report.output.markdown}',
        inputs: {},
        outputSchema: [
          {
            name: 'finalReport',
            type: 'string',
            required: true,
            description: '审核后终稿',
          },
          {
            name: 'summary',
            type: 'string',
            required: true,
            description: '一句话摘要',
          },
        ],
      },
      end: {
        kind: 'end',
        outputs: [
          { name: 'report', value: '${review_report.output.finalReport}' },
          { name: 'summary', value: '${review_report.output.summary}' },
        ],
      },
    },
  }

  return layoutDraft(canvas, business)
}

function buildParallelResearchDraft() {
  const canvas: EditorCanvasDocument = {
    nodes: [
      { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
      {
        id: 'fork_research',
        kind: 'parallel',
        label: '并行分叉',
        position: { x: 260, y: 0 },
      },
      {
        id: 'market_research',
        kind: 'agent',
        label: '行业资料检索',
        position: { x: 540, y: -80 },
      },
      {
        id: 'data_analysis',
        kind: 'agent',
        label: '内部数据分析',
        position: { x: 540, y: 80 },
      },
      {
        id: 'join_research',
        kind: 'join',
        label: '结果汇聚',
        position: { x: 840, y: 0 },
      },
      {
        id: 'synthesize_brief',
        kind: 'agent',
        label: '综合研报撰写',
        position: { x: 1120, y: 0 },
      },
      { id: 'end', kind: 'end', label: '结束', position: { x: 1420, y: 0 } },
    ],
    edges: [
      { id: 'e_start_fork', source: 'start', target: 'fork_research' },
      {
        id: 'e_fork_market',
        source: 'fork_research',
        target: 'market_research',
      },
      {
        id: 'e_fork_data',
        source: 'fork_research',
        target: 'data_analysis',
      },
      {
        id: 'e_market_join',
        source: 'market_research',
        target: 'join_research',
      },
      { id: 'e_data_join', source: 'data_analysis', target: 'join_research' },
      {
        id: 'e_join_synth',
        source: 'join_research',
        target: 'synthesize_brief',
      },
      { id: 'e_synth_end', source: 'synthesize_brief', target: 'end' },
    ],
  }

  const business: WorkbenchBusinessConfig = {
    nodes: {
      start: {
        kind: 'start',
        inputSchema: [
          {
            name: 'topic',
            type: 'string',
            required: true,
            description: '调研课题',
          },
        ],
      },
      fork_research: { kind: 'parallel' },
      market_research: {
        kind: 'agent',
        agentCode: 'research-agent',
        instruction:
          '针对课题「${workflow.input.topic}」收集外部竞品动态、行业趋势与关键事实依据。',
        inputs: {},
        outputSchema: [
          {
            name: 'findings',
            type: 'string',
            required: true,
            description: '外部调研摘要',
          },
        ],
      },
      data_analysis: {
        kind: 'agent',
        agentCode: 'analyst-agent',
        instruction:
          '针对课题「${workflow.input.topic}」整理内部业务指标表现与增长瓶颈。',
        inputs: {},
        outputSchema: [
          {
            name: 'metrics',
            type: 'string',
            required: true,
            description: '内部数据洞察',
          },
        ],
      },
      join_research: {
        kind: 'join',
        waitFor: 'all',
        outputSchema: [
          {
            name: 'merged',
            type: 'string',
            required: true,
            description: '并行调研汇总结果',
          },
        ],
      },
      synthesize_brief: {
        kind: 'agent',
        agentCode: 'writer-agent',
        instruction:
          '融合以下并行调研汇聚结果，输出「${workflow.input.topic}」决策简报：\n${join_research.output.merged}',
        inputs: {},
        outputSchema: [
          {
            name: 'brief',
            type: 'string',
            required: true,
            description: '决策简报',
          },
        ],
      },
      end: {
        kind: 'end',
        outputs: [{ name: 'brief', value: '${synthesize_brief.output.brief}' }],
      },
    },
  }

  return layoutDraft(canvas, business)
}

function buildContentApprovalDraft() {
  const canvas: EditorCanvasDocument = {
    nodes: [
      { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
      {
        id: 'draft_content',
        kind: 'agent',
        label: '内容起草',
        position: { x: 320, y: 0 },
      },
      {
        id: 'compliance_check',
        kind: 'agent',
        label: '合规初审',
        position: { x: 640, y: 0 },
      },
      {
        id: 'human_approval',
        kind: 'human',
        label: '人工终审',
        position: { x: 960, y: 0 },
      },
      {
        id: 'publish_notify',
        kind: 'agent',
        label: '渠道分发',
        position: { x: 1280, y: 0 },
      },
      { id: 'end', kind: 'end', label: '结束', position: { x: 1600, y: 0 } },
    ],
    edges: [
      { id: 'e_start_draft', source: 'start', target: 'draft_content' },
      {
        id: 'e_draft_check',
        source: 'draft_content',
        target: 'compliance_check',
      },
      {
        id: 'e_check_human',
        source: 'compliance_check',
        target: 'human_approval',
      },
      {
        id: 'e_human_notify',
        source: 'human_approval',
        target: 'publish_notify',
      },
      { id: 'e_notify_end', source: 'publish_notify', target: 'end' },
    ],
  }

  const business: WorkbenchBusinessConfig = {
    nodes: {
      start: {
        kind: 'start',
        inputSchema: [
          {
            name: 'topic',
            type: 'string',
            required: true,
            description: '发布主题',
          },
          {
            name: 'channel',
            type: 'string',
            required: false,
            description: '目标发布渠道',
          },
        ],
      },
      draft_content: {
        kind: 'agent',
        agentCode: 'writer-agent',
        instruction:
          '面向渠道「${workflow.input.channel}」起草关于「${workflow.input.topic}」的正式对外文案。',
        inputs: {},
        outputSchema: [
          {
            name: 'draft',
            type: 'string',
            required: true,
            description: '文案初稿',
          },
        ],
      },
      compliance_check: {
        kind: 'agent',
        agentCode: 'reviewer-agent',
        instruction:
          '核查以下文案的敏感表述、事实准确性与品牌规范，输出审校稿与核查结论：\n${draft_content.output.draft}',
        inputs: {},
        outputSchema: [
          {
            name: 'revisedDraft',
            type: 'string',
            required: true,
            description: '审校稿',
          },
          {
            name: 'notes',
            type: 'string',
            required: false,
            description: '合规备注',
          },
        ],
      },
      human_approval: {
        kind: 'human',
        title: '终审对外发布文案',
        description:
          '请核对审校稿并确认是否发布：\n${compliance_check.output.revisedDraft}\n合规备注：${compliance_check.output.notes}',
        assigneeRoles: ['reviewer'],
        outputSchema: [
          {
            name: 'approved',
            type: 'boolean',
            required: true,
            description: '是否批准发布',
          },
          {
            name: 'comment',
            type: 'string',
            required: false,
            description: '审批意见',
          },
        ],
      },
      publish_notify: {
        kind: 'agent',
        agentCode: 'notifier-agent',
        instruction:
          '根据审批意见（${human_approval.output.comment}）整理发布回执并生成渠道分发消息：\n${compliance_check.output.revisedDraft}',
        inputs: {},
        outputSchema: [
          {
            name: 'receipt',
            type: 'string',
            required: true,
            description: '分发回执',
          },
        ],
      },
      end: {
        kind: 'end',
        outputs: [
          { name: 'receipt', value: '${publish_notify.output.receipt}' },
          { name: 'approved', value: '${human_approval.output.approved}' },
        ],
      },
    },
  }

  return layoutDraft(canvas, business)
}

function buildTicketTriageDraft() {
  const canvas: EditorCanvasDocument = {
    nodes: [
      { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
      {
        id: 'classify_ticket',
        kind: 'agent',
        label: '工单分诊',
        position: { x: 300, y: 0 },
      },
      {
        id: 'route_severity',
        kind: 'condition',
        label: '优先级路由',
        position: { x: 600, y: 0 },
      },
      {
        id: 'ops_escalation',
        kind: 'agent',
        label: '故障应急排查',
        position: { x: 920, y: -90 },
      },
      {
        id: 'standard_reply',
        kind: 'agent',
        label: '常规回复拟稿',
        position: { x: 920, y: 90 },
      },
      { id: 'end', kind: 'end', label: '结束', position: { x: 1240, y: 0 } },
    ],
    edges: [
      { id: 'e_start_classify', source: 'start', target: 'classify_ticket' },
      {
        id: 'e_classify_route',
        source: 'classify_ticket',
        target: 'route_severity',
      },
      {
        id: 'e_route_urgent',
        source: 'route_severity',
        target: 'ops_escalation',
        sourceHandle: 'urgent',
      },
      {
        id: 'e_route_normal',
        source: 'route_severity',
        target: 'standard_reply',
        sourceHandle: 'normal',
      },
      { id: 'e_ops_end', source: 'ops_escalation', target: 'end' },
      { id: 'e_reply_end', source: 'standard_reply', target: 'end' },
    ],
  }

  const business: WorkbenchBusinessConfig = {
    nodes: {
      start: {
        kind: 'start',
        inputSchema: [
          {
            name: 'topic',
            type: 'string',
            required: true,
            description: '工单内容摘要',
          },
        ],
      },
      classify_ticket: {
        kind: 'agent',
        agentCode: 'ops-agent',
        instruction:
          '分析客户工单「${workflow.input.topic}」，判断严重级别（high 或 normal）并提炼核心诉求。',
        inputs: {},
        outputSchema: [
          {
            name: 'severity',
            type: 'string',
            required: true,
            description: '严重级别 (high/normal)',
          },
          {
            name: 'summary',
            type: 'string',
            required: true,
            description: '问题摘要',
          },
        ],
      },
      route_severity: {
        kind: 'condition',
        defaultBranchId: 'normal',
        branches: [
          {
            id: 'urgent',
            label: '高优故障',
            rule: {
              combinator: 'all',
              conditions: [
                {
                  left: {
                    kind: 'nodeOutput',
                    nodeId: 'classify_ticket',
                    path: ['severity'],
                  },
                  operator: 'eq',
                  right: { kind: 'literal', value: 'high' },
                },
              ],
            },
          },
          {
            id: 'normal',
            label: '常规工单',
            rule: {
              combinator: 'any',
              conditions: [
                {
                  left: { kind: 'literal', value: '' },
                  operator: 'isNotEmpty',
                },
              ],
            },
          },
        ],
      },
      ops_escalation: {
        kind: 'agent',
        agentCode: 'ops-agent',
        instruction:
          '针对高优故障「${classify_ticket.output.summary}」输出根因排查清单与应急止损建议。',
        inputs: {},
        outputSchema: [
          {
            name: 'actionPlan',
            type: 'string',
            required: true,
            description: '应急处置方案',
          },
        ],
      },
      standard_reply: {
        kind: 'agent',
        agentCode: 'notifier-agent',
        instruction:
          '针对常规咨询「${classify_ticket.output.summary}」生成友好、清晰的标准客户回复。',
        inputs: {},
        outputSchema: [
          {
            name: 'reply',
            type: 'string',
            required: true,
            description: '客户回复文案',
          },
        ],
      },
      end: {
        kind: 'end',
        outputs: [
          { name: 'severity', value: '${classify_ticket.output.severity}' },
          { name: 'summary', value: '${classify_ticket.output.summary}' },
        ],
      },
    },
  }

  return layoutDraft(canvas, business)
}

function buildQualityLoopDraft() {
  const canvas: EditorCanvasDocument = {
    nodes: [
      { id: 'start', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
      {
        id: 'initial_draft',
        kind: 'agent',
        label: '初稿撰写',
        position: { x: 300, y: 0 },
      },
      {
        id: 'polish_loop',
        kind: 'loop',
        label: '多轮质检循环',
        position: { x: 600, y: 0 },
      },
      {
        id: 'loop_review',
        kind: 'agent',
        label: '质检与润色',
        position: { x: 640, y: 60 },
        parentId: 'polish_loop',
      },
      { id: 'end', kind: 'end', label: '结束', position: { x: 1020, y: 0 } },
    ],
    edges: [
      { id: 'e_start_draft', source: 'start', target: 'initial_draft' },
      { id: 'e_draft_loop', source: 'initial_draft', target: 'polish_loop' },
      {
        id: 'e_loop_body',
        source: 'polish_loop',
        target: 'loop_review',
        sourceHandle: 'body',
      },
      { id: 'e_body_return', source: 'loop_review', target: 'polish_loop' },
      {
        id: 'e_loop_end',
        source: 'polish_loop',
        target: 'end',
        sourceHandle: 'next',
      },
    ],
  }

  const business: WorkbenchBusinessConfig = {
    nodes: {
      start: {
        kind: 'start',
        inputSchema: [
          {
            name: 'topic',
            type: 'string',
            required: true,
            description: '创作主题',
          },
        ],
      },
      initial_draft: {
        kind: 'agent',
        agentCode: 'writer-agent',
        instruction: '围绕「${workflow.input.topic}」撰写结构完整的内容初稿。',
        inputs: {},
        outputSchema: [
          {
            name: 'content',
            type: 'string',
            required: true,
            description: '初稿正文',
          },
        ],
      },
      polish_loop: {
        kind: 'loop',
        mode: 'condition',
        condition: 'true',
        maxIterations: 2,
        outputSchema: [
          {
            name: 'results',
            type: 'array',
            itemType: 'string',
            required: false,
            description: '各轮质检记录',
          },
        ],
      },
      loop_review: {
        kind: 'agent',
        agentCode: 'reviewer-agent',
        instruction:
          '对以下文稿执行第 ${polish_loop.output.loopIndex} 轮质检校对并给出优化版本：\n${initial_draft.output.content}',
        inputs: {},
        outputSchema: [
          {
            name: 'polished',
            type: 'string',
            required: true,
            description: '本轮优化稿',
          },
        ],
      },
      end: {
        kind: 'end',
        outputs: [
          { name: 'draft', value: '${initial_draft.output.content}' },
          { name: 'iterations', value: '${polish_loop.output.results}' },
        ],
      },
    },
  }

  return layoutDraft(canvas, business)
}

export const WORKFLOW_SCENARIOS: WorkflowScenarioPreset[] = [
  {
    id: 'daily-report',
    name: '业务日报 / 周报生成',
    defaultWorkflowName: '业务日报自动生成',
    category: '内容与汇报',
    patternLabel: '多步串联',
    stepsPreview: ['指标归因', '撰写报告', '质量审核'],
    icon: 'file-text',
    readyToPublish: true,
    buildDraft: buildDailyReportDraft,
  },
  {
    id: 'parallel-research',
    name: '多维度并行调研汇总',
    defaultWorkflowName: '多维度并行调研汇总',
    category: '调研与分析',
    patternLabel: '并行汇聚',
    stepsPreview: ['行业检索 + 数据分析', '结果汇聚', '综合研报'],
    icon: 'git-fork',
    readyToPublish: true,
    buildDraft: buildParallelResearchDraft,
  },
  {
    id: 'content-approval',
    name: '内容起草与人工审批',
    defaultWorkflowName: '对外内容审批发布',
    category: '协同与审批',
    patternLabel: '人机协同',
    stepsPreview: ['内容起草', '合规初审', '人工终审', '渠道分发'],
    icon: 'user-check',
    readyToPublish: true,
    buildDraft: buildContentApprovalDraft,
  },
  {
    id: 'ticket-triage',
    name: '客户工单智能分流',
    defaultWorkflowName: '客户工单智能分流',
    category: '运营与客服',
    patternLabel: '条件路由',
    stepsPreview: ['工单分诊', '高优排查 / 常规回复'],
    icon: 'git-branch',
    readyToPublish: true,
    buildDraft: buildTicketTriageDraft,
  },
  {
    id: 'quality-loop',
    name: '内容多轮质检循环',
    defaultWorkflowName: '内容多轮质检优化',
    category: '质量保障',
    patternLabel: '循环迭代',
    stepsPreview: ['初稿撰写', '循环容器 [质检与润色]'],
    icon: 'repeat',
    readyToPublish: true,
    buildDraft: buildQualityLoopDraft,
  },
  {
    id: 'blank',
    name: '空白流程',
    defaultWorkflowName: '',
    category: '自定义',
    patternLabel: '自定义编排',
    stepsPreview: ['开始', 'Agent A', 'Agent B', '结束'],
    icon: 'sparkles',
    readyToPublish: false,
    buildDraft: buildSkeletonDraft,
  },
]

export function getWorkflowScenarioById(
  id: WorkflowScenarioId
): WorkflowScenarioPreset {
  return (
    WORKFLOW_SCENARIOS.find((scenario) => scenario.id === id) ??
    WORKFLOW_SCENARIOS[0]
  )
}

export function buildScenarioDraft(scenarioId: WorkflowScenarioId): {
  canvas: EditorCanvasDocument
  business: WorkbenchBusinessConfig
} {
  return getWorkflowScenarioById(scenarioId).buildDraft()
}

/**
 * 切换场景时的智能名称联动：仅当用户尚未手改名称（为空或等于上一个场景默认名）时更新推荐名称。
 */
export function resolveSuggestedScenarioName(
  currentName: string,
  previousScenarioId: WorkflowScenarioId,
  nextScenarioId: WorkflowScenarioId
): string {
  const prevDefault = getWorkflowScenarioById(
    previousScenarioId
  ).defaultWorkflowName
  const nextDefault = getWorkflowScenarioById(
    nextScenarioId
  ).defaultWorkflowName
  const trimmed = currentName.trim()
  if (trimmed.length === 0 || trimmed === prevDefault) {
    return nextDefault
  }
  return currentName
}
