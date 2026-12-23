/**
 * 统一变量选择器：面向业务用户的可视化变量插入入口。
 * 与原生 ${...} 表达式解耦：展示中文标签/类型/描述，选中后返回稳定 token。
 */
import { useMemo, useState } from 'react'
import { Braces, Search } from 'lucide-react'
import type { VisibleVariable } from '@workbench-workflow/contracts'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  useSelectedNodeId,
  useVisibleVariables,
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
  variables: VisibleVariable[]
}

/** 展示层中文标签：不向普通用户暴露 ${...} 源码 */
export function formatVariableLabel(variable: VisibleVariable): string {
  if (variable.source === 'workflowInput') {
    return `工作流输入${
      variable.path.length > 0 ? `.${variable.path.join('.')}` : ''
    }`
  }
  if (variable.source === 'loopItem') {
    return `${variable.nodeLabel}.当前元素${
      variable.path.length > 0 ? `.${variable.path.join('.')}` : ''
    }`
  }
  if (variable.source === 'loopIndex') {
    return `${variable.nodeLabel}.轮次`
  }
  return `${variable.nodeLabel}.${variable.path.join('.')}`
}

export function formatVariableType(variable: VisibleVariable): string {
  if (variable.type === 'array' && variable.itemType) {
    return `${TYPE_LABELS[variable.itemType] ?? variable.itemType}[]`
  }
  return TYPE_LABELS[variable.type] ?? variable.type
}

/** 按来源节点分组，保留可见性算法给出的顺序 */
export function groupVisibleVariables(
  variables: VisibleVariable[],
): VariableGroup[] {
  const groups = new Map<string, VariableGroup>()
  for (const variable of variables) {
    const key =
      variable.source === 'workflowInput'
        ? 'workflowInput'
        : `${variable.source === 'nodeOutput' ? 'nodeOutput' : 'loop'}:${variable.nodeId ?? ''}`
    const label =
      variable.source === 'workflowInput'
        ? '工作流输入'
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
  const variables = useVisibleVariables(effectiveNodeId)
  const [query, setQuery] = useState('')

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (!keyword) return variables
    return variables.filter((variable) => {
      const haystack = [
        formatVariableLabel(variable),
        formatVariableType(variable),
        variable.description ?? '',
        variable.path.join('.'),
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(keyword)
    })
  }, [variables, query])

  const groups = useMemo(() => groupVisibleVariables(filtered), [filtered])

  return (
    <div
      className={cn('flex max-h-96 flex-col overflow-hidden', className)}
      data-testid='variable-picker-panel'
    >
      <div className='border-b p-2'>
        <div className='relative'>
          <Search className='text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2' />
          <Input
            aria-label='搜索变量'
            className='h-8 pl-8 text-xs'
            onChange={(event) => setQuery(event.target.value)}
            placeholder='搜索变量名称、路径或说明…'
            value={query}
          />
        </div>
      </div>

      <div className='min-h-0 flex-1 overflow-y-auto p-1'>
        {groups.length === 0 ? (
          <p className='text-muted-foreground px-2 py-6 text-center text-xs'>
            {variables.length === 0
              ? '暂无可引用的变量。请先为上游节点配置输出字段。'
              : '没有匹配的变量'}
          </p>
        ) : (
          groups.map((group) => (
            <div className='mb-1 last:mb-0' key={group.key}>
              <div className='text-muted-foreground px-2 py-1.5 text-[11px] font-medium'>
                {group.label}
              </div>
              <div className='space-y-0.5'>
                {group.variables.map((variable) => (
                  <button
                    className='hover:bg-accent flex w-full flex-col gap-0.5 rounded-sm px-2 py-1.5 text-left text-xs transition-colors'
                    data-testid='variable-picker-option'
                    data-token={variable.token}
                    disabled={!onSelect}
                    key={`${variable.source}:${variable.token}`}
                    onClick={() => onSelect?.(variable)}
                    type='button'
                  >
                    <span className='flex items-center justify-between gap-2'>
                      <span className='truncate font-medium'>
                        {formatVariableLabel(variable)}
                      </span>
                      <span className='bg-muted text-muted-foreground shrink-0 rounded px-1.5 py-0.5 text-[10px]'>
                        {formatVariableType(variable)}
                      </span>
                    </span>
                    {variable.description ? (
                      <span className='text-muted-foreground truncate text-[11px]'>
                        {variable.description}
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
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
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          aria-label='插入变量'
          className={cn(
            'text-muted-foreground hover:text-foreground h-7 w-7',
            className,
          )}
          data-testid='insert-variable-button'
          disabled={disabled}
          size='icon'
          title='插入变量'
          type='button'
          variant='ghost'
        >
          <Braces className='h-3.5 w-3.5' />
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
