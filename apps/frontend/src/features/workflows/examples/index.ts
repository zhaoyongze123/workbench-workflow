import {
  workflowExportDocumentSchema,
  type WorkflowExportDocument,
} from '@workbench-workflow/contracts'
import dailyIndustryBrief from './daily-industry-brief.json'
import contractReview from './contract-review.json'
import parallelMarketResearch from './parallel-market-research.json'
import articleQualityLoop from './article-quality-loop.json'
import customerNeedsReport from './customer-needs-report.json'

export interface WorkflowExample {
  id: string
  name: string
  summary: string
  pattern: string
  document: WorkflowExportDocument
}

function parseExample(document: unknown): WorkflowExportDocument {
  return workflowExportDocumentSchema.parse(document)
}

/** 本地可导入的流程结构示例；Agent 标识留空，导入后由使用者绑定自己的资源。 */
export const WORKFLOW_EXAMPLES: WorkflowExample[] = [
  {
    id: 'daily-industry-brief',
    name: '每日行业资讯简报',
    summary: '每天 9 点整理资讯并撰写简报。',
    pattern: '定时 · 串行',
    document: parseExample(dailyIndustryBrief),
  },
  {
    id: 'contract-review',
    name: '合同审核与人工确认',
    summary: '高风险合同交给人工确认。',
    pattern: '条件 · 人工确认',
    document: parseExample(contractReview),
  },
  {
    id: 'parallel-market-research',
    name: '多维市场调研与汇总',
    summary: '分头调研竞品、趋势和客户需求。',
    pattern: '并行 · 汇聚',
    document: parseExample(parallelMarketResearch),
  },
  {
    id: 'article-quality-loop',
    name: '文章生成与质量反馈循环',
    summary: '按意见修改，最多审核 4 轮。',
    pattern: '循环 · 反馈',
    document: parseExample(articleQualityLoop),
  },
  {
    id: 'customer-needs-report',
    name: '客户需求分析报告',
    summary: '按目标读者整理需求与待确认事项。',
    pattern: '指定输入 · 报告',
    document: parseExample(customerNeedsReport),
  },
]
