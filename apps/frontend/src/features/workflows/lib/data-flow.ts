import {
  extractReferencesFromValue,
  findInvalidReferences,
  type BusinessNodeConfig,
  type EditorCanvasDocument,
  type VisibleVariable,
  type WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts'

export interface UpstreamSourceSummary {
  key: string
  nodeId?: string
  label: string
  variableCount: number
}

export interface DownstreamConsumerSummary {
  nodeId: string
  label: string
  fields: string[]
}

export interface NodeDataFlowSummary {
  /** 可用上游来源节点分组 */
  upstreamSources: UpstreamSourceSummary[]
  /** 可用上游变量总数 */
  availableVariableCount: number
  /** 当前节点实际引用到的无效变量 token */
  invalidReferences: string[]
  /** 引用了本节点输出的下游节点列表 */
  downstreamConsumers: DownstreamConsumerSummary[]
}

/** 收集节点配置中可能包含 ${...} 模板引用的所有字段值 */
function collectNodeReferenceValues(config: BusinessNodeConfig | undefined): unknown[] {
  if (!config) return []
  switch (config.kind) {
    case 'agent':
      return [config.instruction, config.inputs ?? {}]
    case 'condition':
      return [
        ...config.branches
          .filter((branch) => branch.id !== config.defaultBranchId)
          .map((branch) => branch.rule),
        ...config.branches.flatMap((branch) =>
          (branch.outputMappings ?? []).map((item) => item.value)
        ),
      ]
    case 'loop':
      return [
        ...(config.mode === 'collection'
          ? [config.collection ?? '']
          : [config.condition ?? '', config.exitCondition ?? null]),
        ...(config.variables ?? []).map((item) => item.initialValue),
        ...(config.outputMappings ?? []).map((item) => item.value),
      ]
    case 'supervisor':
      return [config.goal]
    case 'human':
      return [config.description ?? '']
    case 'end':
      return config.outputs.map((item) => item.value)
    case 'join':
      return (config.outputMappings ?? []).map((item) => item.value)
    case 'start':
    case 'parallel':
      return []
  }
}

/**
 * 计算单个节点的轻量数据流摘要（上游来源 + 下游引用 + 失效变量检测），
 * 完全复用 contracts 的 extractReferencesFromValue / findInvalidReferences。
 */
export function computeNodeDataFlowSummary(
  nodeId: string,
  canvas: EditorCanvasDocument,
  business: WorkbenchBusinessConfig,
  visibleVariables: Record<string, VisibleVariable[]>
): NodeDataFlowSummary {
  const vars = visibleVariables[nodeId] ?? []
  const sourceMap = new Map<string, UpstreamSourceSummary>()
  for (const variable of vars) {
    const key =
      variable.source === 'workflowInput'
        ? 'workflowInput'
        : `${variable.source}:${variable.nodeId ?? ''}`
    const existing = sourceMap.get(key)
    if (existing) {
      existing.variableCount += 1
    } else {
      sourceMap.set(key, {
        key,
        nodeId: variable.nodeId,
        label:
          variable.source === 'workflowInput'
            ? '启动输入'
            : variable.source === 'loopVariable'
              ? `${variable.nodeLabel || variable.nodeId || '循环'}（跨轮变量）`
              : variable.nodeLabel || variable.nodeId || '上游步骤',
        variableCount: 1,
      })
    }
  }

  const currentConfig = business.nodes[nodeId]
  const allowedTokens = vars.map((item) => item.token)
  // Loop、Join 与 Condition 的输出映射分别引用循环体内或汇入分支输出，由校验器按作用域校验
  const skipFlatReferenceCheck =
    currentConfig?.kind === 'loop' ||
    currentConfig?.kind === 'join' ||
    currentConfig?.kind === 'condition'
  const invalidReferences = skipFlatReferenceCheck
    ? []
    : findInvalidReferences(
        collectNodeReferenceValues(currentConfig),
        allowedTokens
      )

  // 查找哪些下游节点引用了当前节点输出（或开始节点的 workflowInput）
  const currentNode = canvas.nodes.find((node) => node.id === nodeId)
  const isStart = currentNode?.kind === 'start'
  const currentConfigForLabels = business.nodes[nodeId]
  const resolveFieldLabel = (
    path: string[],
    refKind: 'workflowInput' | 'nodeOutput' | 'loopVariable'
  ): string => {
    if (path.length === 0 || !currentConfigForLabels) return path.join('.')
    if (refKind === 'workflowInput' && currentConfigForLabels.kind === 'start') {
      const f = currentConfigForLabels.inputSchema.find((s) => s.name === path[0])
      return f?.label?.trim() || path.join('.')
    }
    if (refKind === 'loopVariable' && currentConfigForLabels.kind === 'loop') {
      const v = (currentConfigForLabels.variables ?? []).find((x) => x.name === path[0])
      return v?.label?.trim() || path.join('.')
    }
    if (refKind === 'nodeOutput') {
      if (
        currentConfigForLabels.kind === 'agent' ||
        currentConfigForLabels.kind === 'supervisor' ||
        currentConfigForLabels.kind === 'human'
      ) {
        const f = (currentConfigForLabels.outputSchema ?? []).find(
          (s) => s.name === path[0]
        )
        return f?.label?.trim() || path.join('.')
      }
      if (
        currentConfigForLabels.kind === 'loop' ||
        currentConfigForLabels.kind === 'join'
      ) {
        const m = (currentConfigForLabels.outputMappings ?? []).find(
          (x) => x.name === path[0]
        )
        return m?.label?.trim() || path.join('.')
      }
      if (currentConfigForLabels.kind === 'condition') {
        for (const b of currentConfigForLabels.branches) {
          const m = (b.outputMappings ?? []).find((x) => x.name === path[0])
          if (m?.label?.trim()) return m.label.trim()
        }
      }
    }
    return path.join('.')
  }
  const downstreamConsumers: DownstreamConsumerSummary[] = []

  for (const node of canvas.nodes) {
    if (node.id === nodeId) continue
    const refs = extractReferencesFromValue(
      collectNodeReferenceValues(business.nodes[node.id])
    )
    const matchedFields = new Set<string>()
    for (const ref of refs) {
      if (isStart && ref.kind === 'workflowInput') {
        matchedFields.add(
          ref.path.length > 0
            ? resolveFieldLabel(ref.path, 'workflowInput')
            : '全部输入'
        )
      } else if (
        !isStart &&
        (ref.kind === 'nodeOutput' ||
          ref.kind === 'loopItem' ||
          ref.kind === 'loopIndex' ||
          ref.kind === 'loopVariable') &&
        ref.nodeId === nodeId
      ) {
        if (ref.kind === 'loopIndex') {
          matchedFields.add('轮次')
        } else if (ref.kind === 'loopVariable') {
          matchedFields.add(
            `跨轮变量.${resolveFieldLabel(ref.path, 'loopVariable')}`
          )
        } else if (ref.kind === 'loopItem') {
          matchedFields.add(
            ref.path.length > 0 ? `当前项.${ref.path.join('.')}` : '当前项'
          )
        } else {
          matchedFields.add(
            ref.path.length > 0
              ? resolveFieldLabel(ref.path, 'nodeOutput')
              : '输出'
          )
        }
      }
    }
    if (matchedFields.size > 0) {
      downstreamConsumers.push({
        nodeId: node.id,
        label: node.label || node.id,
        fields: Array.from(matchedFields),
      })
    }
  }

  return {
    upstreamSources: Array.from(sourceMap.values()),
    availableVariableCount: vars.length,
    invalidReferences,
    downstreamConsumers,
  }
}

/** 查找与 Parallel 配对的共同下游 Join 节点（若存在） */
export function findPairedJoinForParallel(
  parallelNodeId: string,
  canvas: EditorCanvasDocument
): string | null {
  const nodeKind = new Map(canvas.nodes.map((node) => [node.id, node.kind]))
  const outgoing = new Map<string, string[]>()
  for (const edge of canvas.edges) {
    const list = outgoing.get(edge.source) ?? []
    list.push(edge.target)
    outgoing.set(edge.source, list)
  }
  const branches = outgoing.get(parallelNodeId) ?? []
  if (branches.length === 0) return null

  const findReachableJoins = (startId: string): Map<string, number> => {
    const distances = new Map<string, number>()
    const queue: Array<{ id: string; depth: number }> = [{ id: startId, depth: 0 }]
    const seen = new Set<string>()
    while (queue.length > 0) {
      const current = queue.shift()!
      if (seen.has(current.id)) continue
      seen.add(current.id)
      if (nodeKind.get(current.id) === 'join') {
        distances.set(current.id, current.depth)
        continue
      }
      for (const nextId of outgoing.get(current.id) ?? []) {
        if (!seen.has(nextId)) {
          queue.push({ id: nextId, depth: current.depth + 1 })
        }
      }
    }
    return distances
  }

  const maps = branches.map(findReachableJoins)
  const common = Array.from(maps[0].keys()).filter((joinId) =>
    maps.every((map) => map.has(joinId))
  )
  if (common.length === 0) return null
  common.sort((a, b) => {
    const maxA = Math.max(...maps.map((map) => map.get(a) ?? Number.MAX_SAFE_INTEGER))
    const maxB = Math.max(...maps.map((map) => map.get(b) ?? Number.MAX_SAFE_INTEGER))
    return maxA - maxB
  })
  return common[0]
}

/** 查找与 Join 配对的上游 Parallel 节点（若存在） */
export function findPairedParallelForJoin(
  joinNodeId: string,
  canvas: EditorCanvasDocument
): string | null {
  for (const node of canvas.nodes) {
    if (node.kind !== 'parallel') continue
    if (findPairedJoinForParallel(node.id, canvas) === joinNodeId) {
      return node.id
    }
  }
  return null
}
