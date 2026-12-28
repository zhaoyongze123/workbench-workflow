import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import {
  AlertCircle,
  ExternalLink,
  Link2,
  Loader2,
  RefreshCw,
} from 'lucide-react'
import { presentApiError } from '@/lib/error-presenter'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  useAgentReferencesQuery,
  useAgentsQuery,
} from '@/features/operations/queries'
import { formatWorkflowVersion } from '../api/workflows-api'

/**
 * 克制的节点级 Agent 引用影响入口：
 * 收敛在字段标签旁，以 Popover 按需展示当前选中 Agent 被哪些工作流引用。
 */
export function AgentReferenceList({
  workflowId,
  nodeId,
  agentCodes,
}: {
  workflowId: string
  nodeId: string
  agentCodes: string[]
}) {
  const [open, setOpen] = useState(false)
  const filterCodes = new Set(
    agentCodes.map((code) => code.trim()).filter(Boolean)
  )
  const singleCode =
    filterCodes.size === 1 ? Array.from(filterCodes)[0] : undefined

  const referencesQuery = useAgentReferencesQuery(singleCode, {
    enabled: filterCodes.size > 0,
  })
  const agentsQuery = useAgentsQuery()

  if (filterCodes.size === 0) {
    return null
  }

  const references = (referencesQuery.data?.references ?? []).filter(
    (reference) => filterCodes.has(reference.agentCode)
  )
  const catalogError = agentsQuery.isError
    ? presentApiError(agentsQuery.error)
    : null
  const catalogAvailable = agentsQuery.isSuccess
  const agentNames = new Map(
    (agentsQuery.data ?? []).map((agent) => [agent.code, agent.name])
  )

  const triggerLabel = referencesQuery.isPending
    ? '查看引用'
    : referencesQuery.isError
      ? '引用加载失败'
      : `被 ${references.length} 处引用`

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button
          className='h-5 gap-1 px-1.5 text-[11px] font-normal text-muted-foreground hover:text-foreground'
          data-testid='agent-reference-trigger'
          size='sm'
          type='button'
          variant='ghost'
        >
          <Link2 className='size-3' />
          <span className='tabular-nums'>{triggerLabel}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align='end' className='w-80 p-3'>
        <div className='mb-2 flex items-center justify-between gap-2'>
          <span className='text-xs font-medium'>引用影响</span>
          {!referencesQuery.isPending && !referencesQuery.isError && (
            <Badge className='h-4 px-1.5 text-[10px] tabular-nums' variant='secondary'>
              {references.length}
            </Badge>
          )}
        </div>

        {referencesQuery.isPending ? (
          <div
            className='flex items-center gap-2 rounded-md bg-muted/40 px-2.5 py-2 text-xs text-muted-foreground'
            role='status'
          >
            <Loader2 className='size-3.5 animate-spin' />
            正在查找引用…
          </div>
        ) : referencesQuery.isError ? (
          <div
            className='flex items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-xs text-destructive'
            role='alert'
          >
            <span>引用信息暂时无法加载</span>
            <Button
              className='h-6 shrink-0 px-2 text-xs'
              onClick={() => void referencesQuery.refetch()}
              size='sm'
              type='button'
              variant='outline'
            >
              <RefreshCw className='mr-1 size-3' />
              重试
            </Button>
          </div>
        ) : (
          <div className='space-y-2'>
            {catalogError ? (
              <p className='text-[11px] text-muted-foreground' role='status'>
                {catalogError.code === 'CAPABILITY_UNSUPPORTED'
                  ? 'Agent 目录暂未开放，仅展示工作流内引用'
                  : 'Agent 目录暂不可用，仅展示工作流内引用'}
              </p>
            ) : null}

            {references.length === 0 ? (
              <p className='rounded-md border border-dashed py-4 text-center text-xs text-muted-foreground'>
                已保存的工作流中暂无该 Agent 的引用
              </p>
            ) : (
              <ul className='grid max-h-60 gap-1.5 overflow-auto'>
                {references.map((reference, index) => {
                  const isCurrent =
                    reference.workflowId === workflowId &&
                    reference.nodeId === nodeId &&
                    reference.source === 'draft'
                  const status =
                    reference.source === 'draft'
                      ? '草稿'
                      : `${reference.workflowEnabled ? '已启用' : '已停用'} · ${formatWorkflowVersion(reference.version, reference.versionLabel)}`
                  const missingInCatalog =
                    catalogAvailable && !agentNames.has(reference.agentCode)
                  const agentName =
                    agentNames.get(reference.agentCode) ?? reference.agentCode
                  return (
                    <li
                      className='flex min-w-0 items-center justify-between gap-2 rounded-md border bg-muted/20 px-2 py-1.5 text-xs'
                      key={`${reference.workflowId}:${reference.nodeId}:${reference.source}:${index}`}
                    >
                      <div className='min-w-0 flex-1'>
                        <div className='flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5'>
                          <span className='max-w-full truncate font-medium'>
                            {reference.workflowName}
                          </span>
                          <span className='text-muted-foreground'>/</span>
                          <span className='max-w-full truncate'>
                            {reference.nodeLabel}
                          </span>
                          {isCurrent && (
                            <Badge className='h-4 px-1 text-[10px]' variant='outline'>
                              当前节点
                            </Badge>
                          )}
                        </div>
                        <div className='mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground'>
                          <span className='max-w-full truncate font-mono'>
                            {agentName}
                          </span>
                          <span>{status}</span>
                          {missingInCatalog && (
                            <span className='inline-flex items-center gap-0.5 text-amber-600 dark:text-amber-400'>
                              <AlertCircle className='size-3' />
                              目录未找到
                            </span>
                          )}
                        </div>
                      </div>
                      <Button
                        asChild
                        className='h-6 shrink-0 px-1.5 text-[11px]'
                        onClick={() => setOpen(false)}
                        size='sm'
                        type='button'
                        variant='ghost'
                      >
                        <Link
                          params={{ workflowId: reference.workflowId }}
                          search={{ nodeId: reference.nodeId }}
                          to='/workflows/$workflowId'
                        >
                          <ExternalLink className='mr-1 size-3' />
                          定位
                        </Link>
                      </Button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
