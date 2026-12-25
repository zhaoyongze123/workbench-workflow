/**
 * 统一变量选择器：使用官方 shadcn Command + Popover 模式，
 * 结合 Data Pinning 样本展示每个上游字段的真实值预览。
 */
import { useMemo, useState } from 'react'
import { Braces, Pin } from 'lucide-react'
import type { VisibleVariable } from '@workbench-workflow/contracts'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  WORKFLOW_INPUT_PIN_KEY,
  extractSampleFields,
  formatSamplePreview,
  resolveTokenFromPinned,
} from '../lib/data-pinning'
import {
  useSelectedNodeId,
  useVisibleVariables,
  useWorkflowEditorStore,
} from '../store/workflow-editor-store'

const TYPE_LABELS: Record<string, string> = {
  string: '文本',
  number: '数字',
  boolean: '布尔',
  object: '对象',
  array: '数组',
  datetime: '日期时间',
  file: '文件',
  any: '任意',
}

export interface VariableGroup {
  key: string
  label: string
  variables: EnrichedVariable[]
}

export interface EnrichedVariable extends VisibleVariable {
  samplePreview?: string
  fromPinnedSample?: boolean
}

/** 展示层中文标签：优先使用业务名称 pathLabels，不向普通用户暴露 ${...} 源码 */
export function formatVariableLabel(variable: VisibleVariable): string {
  const displaySegments =
    variable.pathLabels && variable.pathLabels.length > 0
      ? variable.pathLabels
      : variable.path
  if (variable.source === 'workflowInput') {
    return `工作流输入${
      displaySegments.length > 0 ? `.${displaySegments.join('.')}` : ''
    }`
  }
  if (variable.source === 'loopVariable') {
    const varTitle =
      variable.label?.trim() ||
      variable.description?.trim() ||
      displaySegments.join('.')
    return `${variable.nodeLabel}.变量.${varTitle}`
  }
  if (variable.source === 'loopItem') {
    return `${variable.nodeLabel}.当前元素${
      displaySegments.length > 0 ? `.${displaySegments.join('.')}` : ''
    }`
  }
  if (variable.source === 'loopIndex') {
    return `${variable.nodeLabel}.轮次`
  }
  return `${variable.nodeLabel}.${displaySegments.join('.')}`
}

export function formatVariableType(variable: VisibleVariable): string {
  if (variable.type === 'array' && variable.itemType) {
    return `${TYPE_LABELS[variable.itemType] ?? variable.itemType}[]`
  }
  return TYPE_LABELS[variable.type] ?? variable.type
}

/** 按来源节点分组，保留可见性算法给出的顺序 */
export function groupVisibleVariables(
  variables: EnrichedVariable[]
): VariableGroup[] {
  const groups = new Map<string, VariableGroup>()
  for (const variable of variables) {
    const key =
      variable.source === 'workflowInput'
        ? 'workflowInput'
        : variable.source === 'loopVariable'
          ? `loopVar:${variable.nodeId ?? ''}`
          : `${variable.source === 'nodeOutput' ? 'nodeOutput' : 'loop'}:${variable.nodeId ?? ''}`
    const label =
      variable.source === 'workflowInput'
        ? '工作流输入'
        : variable.source === 'loopVariable'
          ? `${variable.nodeLabel}（跨轮变量）`
          : variable.source === 'nodeOutput'
            ? `${variable.nodeLabel} 输出`
            : `${variable.nodeLabel}（循环）`
    const existing = groups.get(key)
    if (existing) {
      existing.variables.push(variable)
    } else {
      groups.set(key, { key, label, variables: [variable] })
    }
  }
  return Array.from(groups.values())
}

/** 查找当前节点的所有祖先上游节点（用于在有 Data Pinning 样本时补充真实字段） */
function findUpstreamNodeIds(
  targetNodeId: string,
  edges: Array<{ source: string; target: string }>
): Set<string> {
  const incoming = new Map<string, string[]>()
  for (const edge of edges) {
    const list = incoming.get(edge.target) ?? []
    list.push(edge.source)
    incoming.set(edge.target, list)
  }
  const visited = new Set<string>()
  const queue = [...(incoming.get(targetNodeId) ?? [])]
  while (queue.length > 0) {
    const current = queue.shift()!
    if (visited.has(current)) continue
    visited.add(current)
    for (const prev of incoming.get(current) ?? []) {
      if (!visited.has(prev)) queue.push(prev)
    }
  }
  return visited
}

export interface VariablePickerPanelProps {
  nodeId?: string | null
  onSelect?: (variable: VisibleVariable) => void
  className?: string
}

export function VariablePickerPanel({
  nodeId,
  onSelect,
  className,
}: VariablePickerPanelProps) {
  const selectedNodeId = useSelectedNodeId()
  const effectiveNodeId = nodeId ?? selectedNodeId
  const declaredVariables = useVisibleVariables(effectiveNodeId)
  const { canvas, pinnedSamples } = useWorkflowEditorStore()

  // 合并声明的可见变量 + 上游节点固定样本中的真实字段与样本值预览
  const variables = useMemo<EnrichedVariable[]>(() => {
    const seenTokens = new Set<string>()
    const enriched: EnrichedVariable[] = declaredVariables.map((variable) => {
      seenTokens.add(variable.token)
      const resolved = resolveTokenFromPinned(variable.token, pinnedSamples)
      return {
        ...variable,
        ...(resolved.found
          ? { samplePreview: formatSamplePreview(resolved.value, 42) }
          : {}),
      }
    })

    if (effectiveNodeId) {
      const upstreamIds = findUpstreamNodeIds(effectiveNodeId, canvas.edges)
      for (const upstreamId of upstreamIds) {
        const sample = pinnedSamples[upstreamId]
        if (!sample) continue
        const upstreamNode = canvas.nodes.find((n) => n.id === upstreamId)
        if (!upstreamNode || upstreamNode.kind === 'start') continue
        for (const field of extractSampleFields(sample, 2)) {
          const token = `\${${upstreamId}.output.${field.path.join('.')}}`
          if (seenTokens.has(token)) continue
          seenTokens.add(token)
          enriched.push({
            source: 'nodeOutput',
            nodeId: upstreamId,
            nodeLabel: upstreamNode.label || upstreamId,
            path: field.path,
            token,
            type: field.type,
            samplePreview: field.previewText,
            fromPinnedSample: true,
          })
        }
      }

      const inputSample = pinnedSamples[WORKFLOW_INPUT_PIN_KEY]
      if (inputSample) {
        for (const field of extractSampleFields(inputSample, 2)) {
          const token = `\${workflow.input.${field.path.join('.')}}`
          if (seenTokens.has(token)) continue
          seenTokens.add(token)
          enriched.push({
            source: 'workflowInput',
            nodeLabel: '工作流输入',
            path: field.path,
            token,
            type: field.type,
            samplePreview: field.previewText,
            fromPinnedSample: true,
          })
        }
      }
    }

    return enriched
  }, [
    declaredVariables,
    effectiveNodeId,
    canvas.edges,
    canvas.nodes,
    pinnedSamples,
  ])

  const groups = useMemo(() => groupVisibleVariables(variables), [variables])

  return (
    <Command
      className={cn('max-h-96', className)}
      data-testid='variable-picker-panel'
    >
      <CommandInput aria-label='搜索变量' placeholder='搜索字段或样本值…' />
      <CommandList>
        <CommandEmpty>
          {variables.length === 0 ? '暂无可引用变量' : '无匹配变量'}
        </CommandEmpty>
        {groups.map((group) => (
          <CommandGroup heading={group.label} key={group.key}>
            {group.variables.map((variable) => (
              <CommandItem
                className='flex flex-col items-stretch gap-1 py-2'
                data-testid='variable-picker-option'
                data-token={variable.token}
                disabled={!onSelect}
                key={`${variable.source}:${variable.token}`}
                onSelect={() => onSelect?.(variable)}
                value={`${formatVariableLabel(variable)} ${formatVariableType(variable)} ${variable.description ?? ''} ${variable.samplePreview ?? ''} ${variable.path.join('.')}`}
              >
                <div className='flex items-center justify-between gap-2'>
                  <span className='flex min-w-0 items-center gap-1.5 truncate text-xs font-medium'>
                    {variable.fromPinnedSample && (
                      <Pin className='text-foreground size-3 shrink-0' />
                    )}
                    <span className='truncate'>
                      {formatVariableLabel(variable)}
                    </span>
                  </span>
                  <Badge
                    className='shrink-0 px-1.5 py-0 text-[10px] font-normal'
                    variant='secondary'
                  >
                    {formatVariableType(variable)}
                  </Badge>
                </div>
                {variable.samplePreview ? (
                  <span
                    className='text-muted-foreground truncate font-mono text-[11px]'
                    data-testid='variable-sample-preview'
                  >
                    {variable.samplePreview}
                  </span>
                ) : variable.description ? (
                  <span className='text-muted-foreground truncate text-[11px]'>
                    {variable.description}
                  </span>
                ) : variable.path.length > 0 &&
                  variable.pathLabels &&
                  variable.pathLabels.join('.') !== variable.path.join('.') ? (
                  <span className='text-muted-foreground truncate font-mono text-[10px]'>
                    {variable.path.join('.')}
                  </span>
                ) : null}
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>
    </Command>
  )
}

export interface VariablePickerProps {
  nodeId?: string | null
  onSelect: (token: string) => void
  disabled?: boolean
  className?: string
}

export function VariablePicker({
  nodeId,
  onSelect,
  disabled,
  className,
}: VariablePickerProps) {
  const [open, setOpen] = useState(false)

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button
          aria-label='插入变量'
          className={cn(
            'text-muted-foreground hover:text-foreground size-7',
            className
          )}
          data-testid='insert-variable-button'
          disabled={disabled}
          size='icon-sm'
          title='插入变量'
          type='button'
          variant='ghost'
        >
          <Braces className='size-3.5' />
        </Button>
      </PopoverTrigger>
      <PopoverContent align='end' className='w-80 p-0' side='bottom'>
        <VariablePickerPanel
          nodeId={nodeId}
          onSelect={(variable) => {
            onSelect(variable.token)
            setOpen(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}
