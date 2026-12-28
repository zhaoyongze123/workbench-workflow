import type {
  EditorCanvasDocument,
  WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts'

const SEEN_KEY = 'workbench-workflow:editor-guide-seen:v1'

export function isBlankWorkflowDraft(
  canvas: EditorCanvasDocument,
  business: WorkbenchBusinessConfig
): boolean {
  const expectedKinds = ['start', 'agent', 'agent', 'end']
  if (
    canvas.nodes.length !== expectedKinds.length ||
    canvas.nodes.some((node, index) => node.kind !== expectedKinds[index]) ||
    canvas.edges.length !== 3
  ) {
    return false
  }

  return canvas.nodes
    .filter((node) => node.kind === 'agent')
    .every((node) => {
      const config = business.nodes[node.id]
      return (
        config?.kind === 'agent' &&
        !config.agentCode &&
        !config.instruction.trim() &&
        Object.keys(config.inputs ?? {}).length === 0 &&
        (config.outputSchema?.length ?? 0) === 0
      )
    })
}

export function shouldShowFirstWorkflowGuide(
  canvas: EditorCanvasDocument,
  business: WorkbenchBusinessConfig
): boolean {
  if (
    typeof window === 'undefined' ||
    !isBlankWorkflowDraft(canvas, business)
  ) {
    return false
  }
  try {
    return window.localStorage.getItem(SEEN_KEY) !== '1'
  } catch {
    return true
  }
}

export function markWorkflowGuideSeen(): void {
  try {
    window.localStorage.setItem(SEEN_KEY, '1')
  } catch {
    // 浏览器禁用本地存储时仍允许本次关闭引导。
  }
}
