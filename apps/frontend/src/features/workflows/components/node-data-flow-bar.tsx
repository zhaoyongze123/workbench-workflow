import { useMemo, useState } from 'react'
import { AlertTriangle, ArrowDownRight, ArrowUpLeft, ChevronDown } from 'lucide-react'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { cn } from '@/lib/utils'
import { computeNodeDataFlowSummary } from '../lib/data-flow'
import { useWorkflowEditorStore } from '../store/workflow-editor-store'

interface NodeDataFlowBarProps {
  nodeId: string
}

/**
 * 节点数据流轻量摘要条：
 * 默认仅占一行安静呈现「N 个可引用来源 · M 个下游引用」（有失效引用时标红），
 * 点击按需展开查看具体上游来源与引用本节点输出的下游步骤，支持点击跳转定位。
 */
export function NodeDataFlowBar({ nodeId }: NodeDataFlowBarProps) {
  const { canvas, business, visibleVariables, focusNode } =
    useWorkflowEditorStore()
  const [open, setOpen] = useState(false)

  const summary = useMemo(
    () => computeNodeDataFlowSummary(nodeId, canvas, business, visibleVariables),
    [nodeId, canvas, business, visibleVariables]
  )

  const hasInvalid = summary.invalidReferences.length > 0
  const hasAnyDetails =
    summary.upstreamSources.length > 0 ||
    summary.downstreamConsumers.length > 0 ||
    hasInvalid

  if (!hasAnyDetails) return null

  const parts: string[] = []
  if (summary.upstreamSources.length > 0) {
    parts.push(`${summary.upstreamSources.length} 个可引用来源`)
  }
  if (summary.downstreamConsumers.length > 0) {
    parts.push(`${summary.downstreamConsumers.length} 个下游引用`)
  }

  return (
    <Collapsible
      className='rounded-md border border-border/70 bg-muted/25'
      data-testid='node-data-flow-bar'
      onOpenChange={setOpen}
      open={open}
    >
      <CollapsibleTrigger asChild>
        <button
          className='flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
          type='button'
        >
          <span className='flex min-w-0 items-center gap-1.5 truncate'>
            {hasInvalid ? (
              <span className='inline-flex items-center gap-1 text-destructive'>
                <AlertTriangle className='size-3.5 shrink-0' />
                <span className='truncate'>
                  {summary.invalidReferences.length} 处变量引用不可用
                </span>
              </span>
            ) : (
              <span className='text-muted-foreground truncate tabular-nums'>
                {parts.join(' · ')}
              </span>
            )}
          </span>
          <ChevronDown
            className={cn(
              'text-muted-foreground size-3.5 shrink-0 transition-transform',
              open && 'rotate-180'
            )}
          />
        </button>
      </CollapsibleTrigger>

      <CollapsibleContent>
        <div className='flex flex-col gap-2.5 border-t border-border/70 px-2.5 py-2 text-xs'>
          {hasInvalid && (
            <div className='flex flex-col gap-1'>
              <span className='text-destructive text-[11px] font-medium'>
                不可用的变量引用
              </span>
              <div className='flex flex-col gap-0.5'>
                {summary.invalidReferences.map((token) => (
                  <span
                    className='text-destructive font-mono text-[11px] break-all'
                    key={token}
                  >
                    {token}
                  </span>
                ))}
              </div>
            </div>
          )}

          {summary.upstreamSources.length > 0 && (
            <div className='flex flex-col gap-1'>
              <span className='text-muted-foreground inline-flex items-center gap-1 text-[11px]'>
                <ArrowUpLeft className='size-3' />
                可用上游来源（共 {summary.availableVariableCount} 个字段）
              </span>
              <div className='flex flex-col gap-1'>
                {summary.upstreamSources.map((source) => (
                  <div
                    className='flex items-center justify-between gap-2 text-[11px]'
                    key={source.key}
                  >
                    {source.nodeId ? (
                      <button
                        className='text-foreground truncate font-medium hover:underline'
                        onClick={() => focusNode(source.nodeId!)}
                        type='button'
                      >
                        {source.label}
                      </button>
                    ) : (
                      <span className='text-foreground truncate font-medium'>
                        {source.label}
                      </span>
                    )}
                    <span className='text-muted-foreground shrink-0 tabular-nums'>
                      {source.variableCount} 个字段
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {summary.downstreamConsumers.length > 0 && (
            <div className='flex flex-col gap-1'>
              <span className='text-muted-foreground inline-flex items-center gap-1 text-[11px]'>
                <ArrowDownRight className='size-3' />
                被下游引用
              </span>
              <div className='flex flex-col gap-1'>
                {summary.downstreamConsumers.map((consumer) => (
                  <div
                    className='flex items-center justify-between gap-2 text-[11px]'
                    key={consumer.nodeId}
                  >
                    <button
                      className='text-foreground truncate font-medium hover:underline'
                      onClick={() => focusNode(consumer.nodeId)}
                      type='button'
                    >
                      {consumer.label}
                    </button>
                    <span className='text-muted-foreground truncate font-mono text-[10px]'>
                      {consumer.fields.join(', ')}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
