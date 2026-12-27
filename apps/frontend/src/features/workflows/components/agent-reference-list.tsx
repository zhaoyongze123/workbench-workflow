import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronDown, ExternalLink, Loader2, RefreshCw } from 'lucide-react'
import { presentApiError } from '@/lib/error-presenter'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { useAgentsQuery } from '@/features/operations/queries'
import {
  formatWorkflowVersion,
  listAgentReferences,
} from '../api/workflows-api'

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
  const filter = agentCodes.length === 1 ? agentCodes[0].trim() : undefined
  const referencesQuery = useQuery({
    queryKey: ['workflows', 'agent-references', filter],
    queryFn: () => listAgentReferences(filter),
    enabled: open,
    staleTime: 15_000,
  })
  const agentsQuery = useAgentsQuery()
  const filterCodes = new Set(
    agentCodes.map((code) => code.trim()).filter(Boolean)
  )
  const references = (referencesQuery.data?.references ?? []).filter(
    (reference) =>
      filterCodes.size === 0 || filterCodes.has(reference.agentCode)
  )
  const catalogError = agentsQuery.isError
    ? presentApiError(agentsQuery.error)
    : null
  const catalogUnknown = !agentsQuery.isSuccess
  const agentNames = new Map(
    (agentsQuery.data ?? []).map((agent) => [agent.code, agent.name])
  )

  return (
    <Collapsible onOpenChange={setOpen} open={open}>
      <CollapsibleTrigger asChild>
        <Button
          className='h-7 w-full justify-between px-2 text-xs font-normal text-muted-foreground'
          type='button'
          variant='ghost'
        >
          <span>
            {filterCodes.size ? 'Agent 引用影响' : '全部 Agent 引用'}
            {open && !referencesQuery.isPending && (
              <span className='ml-1.5 tabular-nums'>({references.length})</span>
            )}
          </span>
          <ChevronDown
            className={`size-3.5 transition-transform ${open ? 'rotate-180' : ''}`}
          />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className='pt-1'>
        {referencesQuery.isPending ? (
          <div
            className='flex items-center gap-2 rounded-md bg-muted/40 px-2.5 py-2 text-xs text-muted-foreground'
            role='status'
          >
            <Loader2 className='size-3.5 animate-spin' /> 正在查找引用…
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
          <div className='space-y-2 rounded-md border bg-muted/20 p-2.5'>
            {catalogError ? (
              <p className='text-xs text-muted-foreground' role='status'>
                {catalogError?.code === 'CAPABILITY_UNSUPPORTED'
                  ? 'Agent 目录未开放，暂时无法核验引用。'
                  : 'Agent 目录暂不可用，无法核验引用。'}
              </p>
            ) : null}
            {references.length === 0 ? (
              <p className='text-xs text-muted-foreground'>
                {filterCodes.size === 0
                  ? '当前账号可见的工作流中没有 Agent 引用。'
                  : '已保存的工作流中暂无该 Agent 的引用。'}
              </p>
            ) : (
              <ul className='grid max-h-64 gap-1.5 overflow-auto'>
                {references.map((reference, index) => {
                  const isCurrent =
                    reference.workflowId === workflowId &&
                    reference.nodeId === nodeId &&
                    reference.source === 'draft'
                  const status =
                    reference.source === 'draft'
                      ? '草稿'
                      : `${reference.workflowEnabled ? '已启用' : '已停用'} · ${formatWorkflowVersion(reference.version, reference.versionLabel)}`
                  const exists = agentNames.has(reference.agentCode)
                  const agentName =
                    agentNames.get(reference.agentCode) ?? reference.agentCode
                  const existenceLabel = agentsQuery.isPending
                    ? '核验中…'
                    : catalogUnknown
                      ? '未核验'
                      : exists
                        ? '目录可用'
                        : '目录中未找到'
                  return (
                    <li
                      className='flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded px-1.5 py-1 text-xs'
                      key={`${reference.workflowId}:${reference.nodeId}:${reference.source}:${index}`}
                    >
                      <div className='min-w-0 flex-1'>
                        <div className='flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5'>
                          <span className='max-w-full truncate font-medium'>
                            {reference.workflowName}
                          </span>
                          <span className='text-muted-foreground'>/</span>
                          <span className='max-w-full truncate'>
                            {reference.nodeLabel}
                          </span>
                          {isCurrent && (
                            <span className='text-muted-foreground'>
                              当前节点
                            </span>
                          )}
                        </div>
                        <div className='mt-0.5 flex flex-wrap gap-x-2 text-[11px] text-muted-foreground'>
                          <span className='max-w-full truncate'>
                            {agentName}
                          </span>
                          <span>{status}</span>
                          <span>{existenceLabel}</span>
                        </div>
                      </div>
                      <Button
                        asChild
                        className='h-6 shrink-0 px-1.5 text-[11px]'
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
            <p className='text-[10px] text-muted-foreground'>
              范围：
              {referencesQuery.data?.ownerScope === 'unowned'
                ? '本地未归属工作流'
                : '当前账号工作流'}
            </p>
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}
