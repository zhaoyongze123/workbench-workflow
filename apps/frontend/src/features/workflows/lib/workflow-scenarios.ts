import type {
  EditorCanvasDocument,
  WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts'
import { buildSkeletonDraft } from '../default-skeleton'
import { computeDagreLayout } from './dagre-layout'

export type WorkflowScenarioId =
  | 'daily-report'
  | 'parallel-research'
  | 'ticket-triage'
  | 'quality-loop'
  | 'blank'

export type WorkflowScenarioIconKey =
  | 'file-text'
  | 'git-fork'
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
            label: '汇报主题',
            name: 'topic',
            type: 'string',
            required: true,
            description: '汇报主题',
          },
          {
            label: '统计周期',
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
            label: '归因结论',
            name: 'insights',
            type: 'string',
            required: true,
            description: '指标归因结论',
          },
          {
            label: '风险提示',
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
            label: '汇报正文',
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
            label: '审核终稿',
            name: 'finalReport',
            type: 'string',
            required: true,
            description: '审核后终稿',
          },
          {
            label: '一句话摘要',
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
          { label: '最终汇报', name: 'report', value: '${review_report.output.finalReport}' },
          { label: '核心摘要', name: 'summary', value: '${review_report.output.summary}' },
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
            label: '调研课题',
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
            label: '外部调研摘要',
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
            label: '内部数据洞察',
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
        outputMappings: [
          {
            name: 'marketFindings',
            label: '外部调研摘要',
            type: 'string',
            value: '${market_research.output.findings}',
          },
          {
            name: 'internalMetrics',
            label: '内部数据洞察',
            type: 'string',
            value: '${data_analysis.output.metrics}',
          },
        ],
      },
      synthesize_brief: {
        kind: 'agent',
        agentCode: 'writer-agent',
        instruction:
          '融合以下并行调研汇聚结果，输出「${workflow.input.topic}」决策简报：\n- 外部调研：${join_research.output.marketFindings}\n- 内部洞察：${join_research.output.internalMetrics}',
        inputs: {},
        outputSchema: [
          {
            label: '决策简报',
            name: 'brief',
            type: 'string',
            required: true,
            description: '决策简报',
          },
        ],
      },
      end: {
        kind: 'end',
        outputs: [
          { label: '决策简报', name: 'brief', value: '${synthesize_brief.output.brief}' },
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
            label: '工单内容摘要',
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
            label: '严重级别',
            name: 'severity',
            type: 'string',
            required: true,
            description: '严重级别 (high/normal)',
          },
          {
            label: '问题摘要',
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
            outputMappings: [
              {
                name: 'response',
                label: '处置结果',
                type: 'string',
                value: '${ops_escalation.output.actionPlan}',
              },
            ],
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
            outputMappings: [
              {
                name: 'response',
                label: '处置结果',
                type: 'string',
                value: '${standard_reply.output.reply}',
              },
            ],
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
            label: '应急处置方案',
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
            label: '客户回复文案',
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
          { label: '严重级别', name: 'severity', value: '${classify_ticket.output.severity}' },
          { label: '处置结果', name: 'response', value: '${route_severity.output.response}' },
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
        id: 'loop_review',
        kind: 'loop',
        label: '计算与合规审核循环',
        position: { x: 300, y: 0 },
      },
      {
        id: 'calc_agent',
        kind: 'agent',
        label: '报价计算',
        position: { x: 340, y: 70 },
        parentId: 'loop_review',
      },
      {
        id: 'review_agent',
        kind: 'agent',
        label: '合规审核',
        position: { x: 640, y: 70 },
        parentId: 'loop_review',
      },
      {
        id: 'approval_summary',
        kind: 'agent',
        label: '审批单生成',
        position: { x: 1020, y: 0 },
      },
      { id: 'end', kind: 'end', label: '结束', position: { x: 1320, y: 0 } },
    ],
    edges: [
      { id: 'e_start_loop', source: 'start', target: 'loop_review' },
      {
        id: 'e_loop_calc',
        source: 'loop_review',
        target: 'calc_agent',
        sourceHandle: 'body',
      },
      { id: 'e_calc_review', source: 'calc_agent', target: 'review_agent' },
      { id: 'e_review_return', source: 'review_agent', target: 'loop_review' },
      {
        id: 'e_loop_approval',
        source: 'loop_review',
        target: 'approval_summary',
        sourceHandle: 'next',
      },
      { id: 'e_approval_end', source: 'approval_summary', target: 'end' },
    ],
  }

  const business: WorkbenchBusinessConfig = {
    nodes: {
      start: {
        kind: 'start',
        inputSchema: [
          {
            label: '标准刊例价',
            name: 'basePrice',
            type: 'number',
            required: true,
            description: '标准刊例价（元）',
          },
          {
            label: '项目成本价',
            name: 'costPrice',
            type: 'number',
            required: true,
            description: '项目成本价（元）',
          },
          {
            label: '初始申请折扣',
            name: 'discount',
            type: 'number',
            required: true,
            description: '初始申请折扣（0~0.5，如 0.25）',
          },
          {
            label: '最低合规毛利率',
            name: 'minMargin',
            type: 'number',
            required: true,
            description: '最低合规毛利率（如 0.25）',
          },
          {
            label: '每轮收窄幅度',
            name: 'maxDiscountStep',
            type: 'number',
            required: false,
            description: '每轮最多收窄折扣幅度（默认 0.08）',
          },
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
            label: '当前折扣',
            type: 'number',
            initialValue: '${workflow.input.discount}',
            updateValue: '${calc_agent.output.appliedDiscount}',
          },
          {
            name: 'prevResult',
            label: '上轮报价方案',
            type: 'string',
            initialValue: '',
            updateValue: '${calc_agent.output.planSummary}',
          },
          {
            name: 'reviewFeedback',
            label: '审核意见',
            type: 'string',
            initialValue: '',
            updateValue: '${review_agent.output.feedback}',
          },
        ],
        exitCondition: {
          combinator: 'all',
          conditions: [
            {
              left: {
                kind: 'nodeOutput',
                nodeId: 'review_agent',
                path: ['approved'],
              },
              operator: 'eq',
              right: { kind: 'literal', value: true },
            },
          ],
        },
        outputMappings: [
          {
            name: 'finalAmount',
            label: '最终成交价',
            type: 'number',
            value: '${calc_agent.output.finalAmount}',
          },
          {
            name: 'grossMargin',
            label: '最终毛利率',
            type: 'number',
            value: '${calc_agent.output.grossMargin}',
          },
          {
            name: 'planSummary',
            label: '最终报价方案',
            type: 'string',
            value: '${calc_agent.output.planSummary}',
          },
          {
            name: 'reviewComment',
            label: '终审意见',
            type: 'string',
            value: '${review_agent.output.feedback}',
          },
        ],
      },
      calc_agent: {
        kind: 'agent',
        agentCode: 'analyst-agent',
        instruction:
          '基于标准价 ${workflow.input.basePrice}、成本价 ${workflow.input.costPrice} 与当前折扣 ${loop_review.vars.currentDiscount} 计算报价方案。若存在上轮方案（${loop_review.vars.prevResult}）及审核意见（${loop_review.vars.reviewFeedback}），请按审核意见修正折扣后重新计算。',
        inputs: {
          basePrice: '${workflow.input.basePrice}',
          costPrice: '${workflow.input.costPrice}',
          discount: '${loop_review.vars.currentDiscount}',
          minMargin: '${workflow.input.minMargin}',
          maxDiscountStep: '${workflow.input.maxDiscountStep}',
          prevResult: '${loop_review.vars.prevResult}',
          reviewFeedback: '${loop_review.vars.reviewFeedback}',
        },
        outputSchema: [
          {
            label: '本轮成交价',
            name: 'finalAmount',
            type: 'number',
            required: true,
            description: '本轮成交价',
          },
          {
            label: '本轮毛利率',
            name: 'grossMargin',
            type: 'number',
            required: true,
            description: '本轮毛利率',
          },
          {
            label: '本轮执行折扣',
            name: 'appliedDiscount',
            type: 'number',
            required: true,
            description: '本轮执行折扣',
          },
          {
            label: '报价方案摘要',
            name: 'planSummary',
            type: 'string',
            required: true,
            description: '报价方案摘要',
          },
        ],
      },
      review_agent: {
        kind: 'agent',
        agentCode: 'reviewer-agent',
        instruction:
          '核查报价方案（${calc_agent.output.planSummary}，成交价 ${calc_agent.output.finalAmount}，毛利率 ${calc_agent.output.grossMargin}）是否满足最低合规毛利率 ${workflow.input.minMargin}。通过则输出 approved=true；不通过则给出具体修正建议。',
        inputs: {
          finalAmount: '${calc_agent.output.finalAmount}',
          grossMargin: '${calc_agent.output.grossMargin}',
          appliedDiscount: '${calc_agent.output.appliedDiscount}',
          minMargin: '${workflow.input.minMargin}',
          planSummary: '${calc_agent.output.planSummary}',
        },
        outputSchema: [
          {
            label: '是否审核通过',
            name: 'approved',
            type: 'boolean',
            required: true,
            description: '是否审核通过',
          },
          {
            label: '合规评分',
            name: 'score',
            type: 'number',
            required: true,
            description: '合规评分',
          },
          {
            label: '审核意见',
            name: 'feedback',
            type: 'string',
            required: true,
            description: '审核意见与修正建议',
          },
        ],
      },
      approval_summary: {
        kind: 'agent',
        agentCode: 'writer-agent',
        instruction:
          '根据已通过合规审核的最终报价方案生成正式审批单：\n- 最终方案：${loop_review.output.planSummary}\n- 最终成交价：${loop_review.output.finalAmount}\n- 最终毛利率：${loop_review.output.grossMargin}\n- 审核结论：${loop_review.output.reviewComment}',
        inputs: {
          finalAmount: '${loop_review.output.finalAmount}',
          grossMargin: '${loop_review.output.grossMargin}',
          planSummary: '${loop_review.output.planSummary}',
          reviewComment: '${loop_review.output.reviewComment}',
        },
        outputSchema: [
          {
            label: '正式审批单',
            name: 'approvalDoc',
            type: 'string',
            required: true,
            description: '正式审批单正文',
          },
        ],
      },
      end: {
        kind: 'end',
        outputs: [
          { label: '最终成交价', name: 'finalAmount', value: '${loop_review.output.finalAmount}' },
          { label: '最终毛利率', name: 'grossMargin', value: '${loop_review.output.grossMargin}' },
          {
            label: '终审意见',
            name: 'reviewComment',
            value: '${loop_review.output.reviewComment}',
          },
          {
            label: '正式审批单',
            name: 'approvalDoc',
            value: '${approval_summary.output.approvalDoc}',
          },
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
    name: '报价计算与合规审核闭环',
    defaultWorkflowName: '报价方案计算与合规审核闭环',
    category: '质量保障',
    patternLabel: '多 Agent 闭环循环',
    stepsPreview: ['循环 [报价计算 → 合规审核]', '审批单生成'],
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
