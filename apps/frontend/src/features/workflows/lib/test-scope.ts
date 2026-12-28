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
  const labels = agents
    .slice(0, 3)
    .map((node) => node.label)
    .join('、')
  const risk = agents.length
    ? `可能真实调用「${labels}」${agents.length > 3 ? '等' : ''}，包括发送消息、写入数据等外部操作。`
    : ''
  return {
    disabled: false,
    callsAgent: agents.length > 0,
    warning: `从开始重新运行至「${scope.target.label}」，按分支条件执行上游步骤。${risk}`,
  }
}
