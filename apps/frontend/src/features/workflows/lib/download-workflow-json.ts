import type { WorkflowExportDocument } from '@workbench-workflow/contracts'

/** 生成安全的文件名并触发浏览器下载脱敏后的工作流定义 JSON */
export function downloadWorkflowJson(
  documentData: WorkflowExportDocument,
  fallbackName = 'workflow'
) {
  const rawName = (documentData.workflow.name || fallbackName).trim()
  const safeBase =
    rawName
      .replace(/[\\/:*?"<>|]/g, '-')
      .replace(/\s+/g, '-')
      .slice(0, 80) || 'workflow'
  const fileName = `${safeBase}.workflow.json`
  const blob = new Blob([JSON.stringify(documentData, null, 2)], {
    type: 'application/json;charset=utf-8',
  })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
