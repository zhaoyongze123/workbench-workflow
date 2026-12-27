import { hashKey } from '@tanstack/react-query'
import type {
  EditorCanvasDocument,
  WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts'

export interface PublishChangeSummary {
  firstPublish: boolean
  nodes: { added: string[]; removed: string[]; changed: Array<{ label: string; details: string[] }> }
  edges: { added: string[]; removed: string[]; changed: string[] }
  majorChanges: string[]
  unchanged: boolean
}

function same(a: unknown, b: unknown): boolean {
  return hashKey([a]) === hashKey([b])
}

function describeNodes(
  draft: EditorCanvasDocument,
  published: EditorCanvasDocument,
  draftBusiness: WorkbenchBusinessConfig,
  publishedBusiness: WorkbenchBusinessConfig
) {
  const before = new Map(published.nodes.map((node) => [node.id, node]))
  const after = new Map(draft.nodes.map((node) => [node.id, node]))
  const added: string[] = []
  const removed: string[] = []
  const changed: Array<{ label: string; details: string[] }> = []
  for (const [id, node] of after) {
    const old = before.get(id)
    if (!old) {
      added.push(node.label)
      continue
    }
    const details: string[] = []
    if (node.label !== old.label) details.push('名称')
    if (node.kind !== old.kind || node.parentId !== old.parentId) details.push('节点类型或层级')
    const currentConfig = draftBusiness.nodes[id]
    const previousConfig = publishedBusiness.nodes[id]
    if (!same(currentConfig, previousConfig)) {
      if (node.kind === 'start') details.push('开始输入字段')
      else if (node.kind === 'agent' && currentConfig?.kind === 'agent' && previousConfig?.kind === 'agent') {
        const configDetails: string[] = []
        if (currentConfig.agentCode !== previousConfig.agentCode) configDetails.push('智能体引用')
        if (currentConfig.instruction !== previousConfig.instruction) configDetails.push('指令')
        if (!same(currentConfig.outputSchema, previousConfig.outputSchema)) configDetails.push('输出字段')
        details.push(...(configDetails.length > 0 ? configDetails : ['节点配置']))
      } else details.push('节点配置')
    }
    if (details.length > 0) changed.push({ label: node.label, details })
  }
  for (const [id, node] of before) if (!after.has(id)) removed.push(node.label)
  return { added, removed, changed }
}

function describeEdges(draft: EditorCanvasDocument, published: EditorCanvasDocument) {
  const shape = (edge: EditorCanvasDocument['edges'][number]) => ({
    source: edge.source,
    target: edge.target,
    sourceHandle: edge.sourceHandle,
  })
  const before = new Map(published.edges.map((edge) => [edge.id, edge]))
  const after = new Map(draft.edges.map((edge) => [edge.id, edge]))
  const added: string[] = []
  const removed: string[] = []
  const changed: string[] = []
  for (const [id, edge] of after) {
    const old = before.get(id)
    if (!old) added.push(`${edge.source} → ${edge.target}`)
    else if (!same(shape(edge), shape(old))) {
      changed.push(`${old.source} → ${old.target} 调整为 ${edge.source} → ${edge.target}`)
    }
  }
  for (const [id, edge] of before) if (!after.has(id)) removed.push(`${edge.source} → ${edge.target}`)
  return { added, removed, changed }
}

export function summarizePublishChanges(
  draft: { canvas: EditorCanvasDocument; business: WorkbenchBusinessConfig },
  published: { canvas: EditorCanvasDocument; business: WorkbenchBusinessConfig } | null
): PublishChangeSummary {
  if (!published) {
    return {
      firstPublish: true,
      nodes: { added: draft.canvas.nodes.map((node) => node.label), removed: [], changed: [] },
      edges: { added: draft.canvas.edges.map((edge) => `${edge.source} → ${edge.target}`), removed: [], changed: [] },
      majorChanges: ['首次发布，将创建第一个正式版本'],
      unchanged: false,
    }
  }
  const nodes = describeNodes(draft.canvas, published.canvas, draft.business, published.business)
  const edges = describeEdges(draft.canvas, published.canvas)
  const majorChanges: string[] = []
  if (nodes.added.length) majorChanges.push(`新增 ${nodes.added.length} 个节点`)
  if (nodes.removed.length) majorChanges.push(`删除 ${nodes.removed.length} 个节点`)
  majorChanges.push(...nodes.changed.map((node) => `「${node.label}」修改了${node.details.join('、')}`))
  if (edges.added.length) majorChanges.push(`新增 ${edges.added.length} 条连线`)
  if (edges.removed.length || edges.changed.length) majorChanges.push(`调整 ${edges.removed.length + edges.changed.length} 条连线`)
  const unchanged = majorChanges.length === 0
  return { firstPublish: false, nodes, edges, majorChanges: unchanged ? ['与当前正式版本无变化'] : majorChanges, unchanged }
}
