import {
  getNodeTestScope,
  type EditorCanvasDocument,
} from '@workbench-workflow/contracts'

export function describeNodeTest(canvas: EditorCanvasDocument, nodeId: string) {
  const scope = getNodeTestScope(canvas, nodeId)
  if (scope.code)
    return { disabled: true, warning: scope.message, callsAgent: false }

  const agents = scope.nodes.filter(
    ({ kind }) => kind === 'agent' || kind === 'supervisor'
  )
  const shortLabel = (label: string) =>
    label.length > 24 ? label.slice(0, 24) + '…' : label
  const labels = agents
    .slice(0, 3)
    .map((node) => shortLabel(node.label))
    .join('、')
  const risk = agents.length
    ? `可能真实调用「${labels}」${agents.length > 3 ? '等' : ''}，包括发送消息、写入数据等外部操作。`
    : ''
  return {
    disabled: false,
    callsAgent: agents.length > 0,
    warning: `将从开始节点重新执行，直到「${shortLabel(scope.target.label)}」。分支按条件执行。${risk}`,
  }
}
