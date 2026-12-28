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
    summary: '定时触发，按资讯整理、简报撰写顺序串行处理。',
    pattern: '定时 · 串行',
    document: parseExample(dailyIndustryBrief),
  },
  {
    id: 'contract-review',
    name: '合同审核与人工确认',
    summary: '初审后按条件进入人工确认，保留常规分支。',
    pattern: '条件 · 人工确认',
    document: parseExample(contractReview),
  },
  {
    id: 'parallel-market-research',
    name: '多维市场调研与汇总',
    summary: '竞品、趋势、客户需求并行整理，再汇聚成报告。',
    pattern: '并行 · 汇聚',
    document: parseExample(parallelMarketResearch),
  },
  {
    id: 'article-quality-loop',
    name: '文章生成与质量反馈循环',
    summary: '根据审核意见反复修改，达到通过条件后整理终稿。',
    pattern: '循环 · 反馈',
    document: parseExample(articleQualityLoop),
  },
  {
    id: 'customer-needs-report',
    name: '客户需求分析报告',
    summary: '使用明确的客户、需求、背景和报告读者输入生成分析。',
    pattern: '指定输入 · 报告',
    document: parseExample(customerNeedsReport),
  },
]
