import {
  extractReferencesFromValue,
  getAgentHandoffSources,
  type JsonValue,
  type WorkflowDraft,
} from '@workbench-workflow/contracts'
import { renderTemplatePreview, resolveTokenFromPinned } from './data-pinning'

type Samples = Record<string, Record<string, unknown>>

/** 仅替换已固定的值。整字段引用保留对象、数字等原类型，避免把嵌套对象转成字符串。 */
function previewValue(
  value: JsonValue,
  samples: Samples,
  missing: (token: string) => string
): unknown {
  if (typeof value === 'string') {
    const resolved = resolveTokenFromPinned(value, samples)
    if (resolved.found) return resolved.value
    return renderTemplatePreview(value, samples, missing).rendered
  }
  if (Array.isArray(value))
    return value.map((item) => previewValue(item, samples, missing))
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        previewValue(item, samples, missing),
      ])
    )
  }
  return value
}

export function previewAgentInput(
  draft: WorkflowDraft,
  nodeId: string,
  samples: Samples,
  labels: Map<string, string>
) {
  const config = draft.business.nodes[nodeId]
  const sources = getAgentHandoffSources(draft, nodeId)
  const instruction = config?.kind === 'agent' ? config.instruction : ''
  const inputs = config?.kind === 'agent' ? (config.inputs ?? {}) : {}
  const instructionRefs = extractReferencesFromValue(instruction)
  const refs = [...instructionRefs, ...extractReferencesFromValue(inputs)]
  const missing = (token: string) =>
    labels.has(token) ? `[待运行 · ${labels.get(token)}]` : '[引用不可用]'
  const handoff = sources.map(({ id, label }) => {
    const source = draft.business.nodes[id]
    // 汇聚节点只交接映射后的结果，不能直接使用原始分支输出。
    if (source?.kind === 'join' && source.outputMappings?.length) {
      return {
        id,
        label,
        output: Object.fromEntries(
          source.outputMappings.map((field) => [
            field.name,
            previewValue(
              field.value,
              samples,
              (token) =>
                `[待运行 · ${labels.get(token) ?? field.label ?? field.name}]`
            ),
          ])
        ),
      }
    }
    const fields =
      source && 'outputSchema' in source ? source.outputSchema : undefined
    const names = fields?.map((field) => field.label || field.name).join('、')
    return {
      id,
      label,
      output:
        samples[id] ??
        (names ? `待运行，已声明字段：${names}` : '待运行，接收完整输出'),
    }
  })
  return {
    instruction: renderTemplatePreview(instruction, samples, missing).rendered,
    handoff,
    inputs: previewValue(inputs, samples, missing) as Record<string, unknown>,
    instructionRefs: instructionRefs.length,
    references: [
      ...new Set(refs.map((ref) => labels.get(ref.raw) ?? '引用不可用')),
    ],
    overlap: refs.some(
      (ref) =>
        ref.kind === 'nodeOutput' && sources.some(({ id }) => id === ref.nodeId)
    ),
  }
}
