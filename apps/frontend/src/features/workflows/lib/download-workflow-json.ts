import type { WorkflowExportDocument } from '@workbench-workflow/contracts'
import { downloadText } from '@/lib/download-text'

/** 生成安全的文件名并触发浏览器下载脱敏后的工作流定义 JSON */
export function downloadWorkflowJson(
  documentData: WorkflowExportDocument,
  fallbackName = 'workflow'
) {
  const rawName = (documentData.workflow.name || fallbackName).trim()
  downloadText(
    rawName,
    '.workflow.json',
    'application/json',
    JSON.stringify(documentData, null, 2)
  )
}
