import {
  parseReferenceExpression,
  type SchemaField,
} from '@workbench-workflow/contracts'

export const WORKFLOW_INPUT_PIN_KEY = '__workflow_input__'

export interface DiscoveredSampleField {
  path: string[]
  type: SchemaField['type']
  sampleValue: unknown
  previewText: string
}

export function inferFieldType(value: unknown): SchemaField['type'] {
  if (typeof value === 'number') return 'number'
  if (typeof value === 'boolean') return 'boolean'
  if (Array.isArray(value)) return 'array'
  if (value !== null && typeof value === 'object') return 'object'
  return 'string'
}

export function formatSamplePreview(value: unknown, maxLength = 48): string {
  if (value === null) return '空'
  if (value === undefined) return '未定义'
  if (typeof value === 'string') {
    const singleLine = value.replace(/\s+/g, ' ').trim()
    if (singleLine.length <= maxLength) return singleLine
    return `${singleLine.slice(0, maxLength)}…`
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  if (Array.isArray(value)) {
    return `[${value.length} 项]`
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>)
    return `{${keys.slice(0, 3).join(', ')}${keys.length > 3 ? ', …' : ''}}`
  }
  return String(value)
}

/**
 * 递归提取单步试跑或固定样本中的所有可引用字段路径、推断类型与值预览。
 */
export function extractSampleFields(
  data: Record<string, unknown> | null | undefined,
  maxDepth = 3
): DiscoveredSampleField[] {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return []
  const fields: DiscoveredSampleField[] = []

  const visit = (
    obj: Record<string, unknown>,
    prefix: string[],
    depth: number
  ) => {
    for (const [key, value] of Object.entries(obj)) {
      const path = [...prefix, key]
      const type = inferFieldType(value)
      fields.push({
        path,
        type,
        sampleValue: value,
        previewText: formatSamplePreview(value),
      })
      if (
        depth < maxDepth &&
        type === 'object' &&
        value !== null &&
        !Array.isArray(value)
      ) {
        visit(value as Record<string, unknown>, path, depth + 1)
      }
    }
  }

  visit(data, [], 1)
  return fields
}

/**
 * 从真实试跑样本一键推断节点的顶层输出字段约定（SchemaField[]），
 * 让业务人员无需手写字段名即可通过静态校验并在下游引用。
 */
export function inferSchemaFromSample(
  sample: Record<string, unknown>
): SchemaField[] {
  return Object.entries(sample).map(([name, value]) => {
    const type = inferFieldType(value)
    if (type === 'array' && Array.isArray(value) && value.length > 0) {
      const rawItemType = inferFieldType(value[0])
      const itemType: 'string' | 'number' | 'boolean' | 'object' =
        rawItemType === 'number' ||
        rawItemType === 'boolean' ||
        rawItemType === 'object'
          ? rawItemType
          : 'string'
      return {
        name,
        type: 'array',
        itemType,
        description: `样本推断（如：${formatSamplePreview(value, 24)}）`,
      }
    }
    return {
      name,
      type,
      description: `样本推断（如：${formatSamplePreview(value, 24)}）`,
    }
  })
}

function getByPath(root: unknown, path: string[]): unknown {
  let current: unknown = root
  for (const segment of path) {
    if (
      current === null ||
      current === undefined ||
      typeof current !== 'object'
    ) {
      return undefined
    }
    current = (current as Record<string, unknown>)[segment]
  }
  return current
}

/**
 * 根据已固定的样本数据（Data Pinning）解析单个 ${...} 变量 token 的真实值。
 */
export function resolveTokenFromPinned(
  token: string,
  pinnedSamples: Record<string, Record<string, unknown>>
): { found: boolean; value: unknown } {
  const innerMatch = token.match(/^\$\{([^}]+)\}$/)
  if (!innerMatch) return { found: false, value: undefined }
  const parsed = parseReferenceExpression(innerMatch[1], token)
  if (!parsed) return { found: false, value: undefined }

  if (parsed.kind === 'workflowInput') {
    const inputSample = pinnedSamples[WORKFLOW_INPUT_PIN_KEY]
    if (!inputSample) return { found: false, value: undefined }
    const val =
      parsed.path.length === 0
        ? inputSample
        : getByPath(inputSample, parsed.path)
    return val !== undefined
      ? { found: true, value: val }
      : { found: false, value: undefined }
  }

  if (parsed.kind === 'nodeOutput' && parsed.nodeId) {
    const nodeSample = pinnedSamples[parsed.nodeId]
    if (!nodeSample) return { found: false, value: undefined }
    const val =
      parsed.path.length === 0
        ? nodeSample
        : getByPath(nodeSample, parsed.path)
    return val !== undefined
      ? { found: true, value: val }
      : { found: false, value: undefined }
  }

  // 轮次和循环项只在实际运行时确定，不能用固定的第 0 轮代替。
  return { found: false, value: undefined }
}

export interface TemplatePreviewResult {
  rendered: string
  tokenCount: number
  resolvedCount: number
  missingTokens: string[]
}

/**
 * 用已固定的样本数据实时渲染模板字符串（如 Agent 任务指令、End 输出映射），
 * 方便业务人员在运行前直接核对拼接后的真实文案。
 */
export function renderTemplatePreview(
  template: string,
  pinnedSamples: Record<string, Record<string, unknown>>,
  missingLabel?: (token: string) => string
): TemplatePreviewResult {
  const pattern = /\$\{([^}]+)\}/g
  let tokenCount = 0
  let resolvedCount = 0
  const missingTokens: string[] = []

  const rendered = template.replace(pattern, (fullMatch) => {
    tokenCount += 1
    const resolved = resolveTokenFromPinned(fullMatch, pinnedSamples)
    if (!resolved.found) {
      missingTokens.push(fullMatch)
      return missingLabel?.(fullMatch) ?? `[待试跑固定: ${fullMatch.slice(2, -1)}]`
    }
    resolvedCount += 1
    if (
      typeof resolved.value === 'string' ||
      typeof resolved.value === 'number' ||
      typeof resolved.value === 'boolean'
    ) {
      return String(resolved.value)
    }
    return JSON.stringify(resolved.value)
  })

  return { rendered, tokenCount, resolvedCount, missingTokens }
}
