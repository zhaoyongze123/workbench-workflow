import { hashKey } from '@tanstack/react-query'
import type {
  EditorCanvasDocument,
  WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts'

type Definition = {
  canvas: EditorCanvasDocument
  business: WorkbenchBusinessConfig
}

// 使用已有的稳定序列化，忽略数据库 JSON 对象键顺序以及编辑器位置、缩放等布局信息。
const same = (a: unknown, b: unknown) => hashKey([a]) === hashKey([b])

export function summarizePublishChanges(
  draft: Definition,
  published: Definition | null
): string[] {
  if (!published) return ['首次发布，将创建第一个正式版本']
  const changes: string[] = []
  const before = new Map(published.canvas.nodes.map((node) => [node.id, node]))
  for (const node of draft.canvas.nodes) {
    const old = before.get(node.id)
    if (!old) {
      changes.push(`新增节点「${node.label}」`)
      continue
    }
    before.delete(node.id)
    if (node.label !== old.label)
      changes.push(`「${old.label}」改名为「${node.label}」`)
    const details: string[] = []
    if (old.kind !== node.kind || old.parentId !== node.parentId)
      details.push('类型或层级')
    const original = published.business.nodes[node.id]
    const current = draft.business.nodes[node.id]
    if (current?.kind === 'start' && original?.kind === 'start') {
      if (!same(original.inputSchema, current.inputSchema))
        details.push('开始输入字段')
      if (original.businessIdentifierField !== current.businessIdentifierField)
        details.push('业务标识')
    } else if (current?.kind === 'agent' && original?.kind === 'agent') {
      const { agentCode, instruction, outputSchema, ...rest } = current
      const {
        agentCode: code,
        instruction: text,
        outputSchema: schema,
        ...prev
      } = original
      if (agentCode !== code) details.push('智能体引用')
      if (instruction !== text) details.push('指令')
      if (!same(outputSchema, schema)) details.push('输出字段')
      if (!same(rest, prev)) details.push('节点配置')
    } else if (!same(original, current)) details.push('节点配置')
    if (details.length)
      changes.push(`「${node.label}」修改了${details.join('、')}`)
  }
  for (const removed of before.values())
    changes.push(`删除节点「${removed.label}」`)

  const edges = new Map(published.canvas.edges.map((edge) => [edge.id, edge]))
  let added = 0
  let changed = 0
  for (const edge of draft.canvas.edges) {
    const old = edges.get(edge.id)
    if (!old) added++
    else if (
      old.source !== edge.source ||
      old.target !== edge.target ||
      old.sourceHandle !== edge.sourceHandle
    )
      changed++
    edges.delete(edge.id)
  }
  if (added) changes.push(`新增 ${added} 条连线`)
  if (changed) changes.push(`调整 ${changed} 条连线`)
  if (edges.size) changes.push(`删除 ${edges.size} 条连线`)
  return changes.length ? changes : ['与当前正式版本无变化']
}
