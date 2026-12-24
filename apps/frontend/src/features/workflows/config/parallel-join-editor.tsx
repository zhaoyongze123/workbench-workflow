import {
  AlertCircle,
  ArrowRight,
  GitFork,
  GitMerge,
  Lock,
  Plus,
} from 'lucide-react'
import type { BusinessNodeConfig } from '@workbench-workflow/contracts'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { SchemaBuilder } from '../components/schema-builder'
import {
  findPairedJoinForParallel,
  findPairedParallelForJoin,
} from '../lib/data-flow'
import { useWorkflowEditorStore } from '../store/workflow-editor-store'

type JoinConfig = Extract<BusinessNodeConfig, { kind: 'join' }>

/**
 * 并行处理节点配置：
 * 产品层把“并行分发 + 分支 + 汇合”作为整体，支持直接增删分支与一键定位汇合节点。
 */
export function ParallelNodeEditor({ nodeId }: { nodeId: string }) {
  const { canvas, addParallelBranch, focusNode } = useWorkflowEditorStore()

  const branchTargets = canvas.edges
    .filter((edge) => edge.source === nodeId)
    .map((edge) => canvas.nodes.find((node) => node.id === edge.target))
    .filter((node): node is NonNullable<typeof node> => Boolean(node))

  const pairedJoinId = findPairedJoinForParallel(nodeId, canvas)
  const pairedJoin = pairedJoinId
    ? canvas.nodes.find((node) => node.id === pairedJoinId) ?? null
    : null

  return (
    <div className='flex flex-col gap-4' data-testid='parallel-node-editor'>
      <div className='flex flex-col gap-2'>
        <div className='flex items-center justify-between gap-2'>
          <Label className='text-xs font-medium'>
            并行分支（{branchTargets.length} 条）
          </Label>
          <Button
            className='h-7 px-2 text-xs'
            data-testid='parallel-add-branch-button'
            onClick={() => addParallelBranch(nodeId)}
            size='sm'
            type='button'
            variant='outline'
          >
            <Plus className='size-3.5' />
            添加一条并行分支
          </Button>
        </div>

        {branchTargets.length === 0 ? (
          <p className='text-xs text-amber-600 dark:text-amber-400'>
            尚未连接分支，点击上方按钮添加，或从右侧端口连出至少 2 条并行步骤。
          </p>
        ) : (
          <div className='flex flex-col gap-1.5'>
            {branchTargets.map((target, index) => (
              <button
                className='flex items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-left text-xs transition-colors hover:bg-muted/60'
                key={target.id}
                onClick={() => focusNode(target.id)}
                type='button'
              >
                <div className='flex min-w-0 items-center gap-2'>
                  <span className='shrink-0 text-[11px] text-muted-foreground tabular-nums'>
                    分支 {index + 1}
                  </span>
                  <span className='truncate font-medium'>{target.label}</span>
                </div>
                <ArrowRight className='size-3.5 shrink-0 text-muted-foreground' />
              </button>
            ))}
          </div>
        )}
      </div>

      <div className='flex flex-col gap-1.5 rounded-md border bg-muted/20 p-2.5 text-xs'>
        <div className='flex items-center justify-between gap-2'>
          <span className='inline-flex items-center gap-1.5 text-muted-foreground'>
            <GitMerge className='size-3.5' />
            配对汇合节点
          </span>
          {pairedJoin ? (
            <button
              className='inline-flex items-center gap-1 font-medium text-foreground hover:underline'
              onClick={() => focusNode(pairedJoin.id)}
              type='button'
            >
              <span className='max-w-36 truncate'>{pairedJoin.label}</span>
              <ArrowRight className='size-3 text-muted-foreground' />
            </button>
          ) : (
            <span className='inline-flex items-center gap-1 text-amber-600 dark:text-amber-400'>
              <AlertCircle className='size-3' />
              尚未汇合
            </span>
          )}
        </div>
        {!pairedJoin && (
          <p className='text-[11px] text-muted-foreground'>
            所有并行分支需连接到同一个「分支汇聚」节点，才能继续后续步骤。
          </p>
        )}
      </div>
    </div>
  )
}

/**
 * 分支汇聚节点配置：
 * 锁定“等待全部并行分支完成”（与引擎能力严格一致，不暴露不可编译选项）。
 */
export function JoinNodeEditor({
  nodeId,
  config,
}: {
  nodeId: string
  config: JoinConfig
}) {
  const { canvas, focusNode, updateNodeOutputSchema } = useWorkflowEditorStore()

  const incomingSources = canvas.edges
    .filter((edge) => edge.target === nodeId)
    .map((edge) => canvas.nodes.find((node) => node.id === edge.source))
    .filter((node): node is NonNullable<typeof node> => Boolean(node))

  const pairedParallelId = findPairedParallelForJoin(nodeId, canvas)
  const pairedParallel = pairedParallelId
    ? canvas.nodes.find((node) => node.id === pairedParallelId) ?? null
    : null

  return (
    <div className='flex flex-col gap-4' data-testid='join-node-editor'>
      <div className='flex items-center justify-between gap-2 rounded-md border bg-muted/25 px-3 py-2.5 text-xs'>
        <div className='flex items-center gap-2'>
          <Lock className='size-3.5 shrink-0 text-muted-foreground' />
          <span className='font-medium'>等待全部并行分支完成</span>
        </div>
        <TooltipProvider delayDuration={180}>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className='cursor-help text-[11px] text-muted-foreground underline decoration-dotted'>
                固定策略
              </span>
            </TooltipTrigger>
            <TooltipContent className='max-w-60 text-xs'>
              当前流程引擎仅支持全部并行分支完成后汇合继续，确保下游引用的各分支数据完整可用。
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>

      <div className='flex flex-col gap-1.5'>
        <Label className='text-xs font-medium'>
          汇入分支（{incomingSources.length} 条）
        </Label>
        {incomingSources.length === 0 ? (
          <p className='text-xs text-muted-foreground'>
            暂无上游连线，请将各并行分支的末尾节点连接到此节点。
          </p>
        ) : (
          <div className='flex flex-col gap-1.5'>
            {incomingSources.map((source) => (
              <button
                className='flex items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-left text-xs transition-colors hover:bg-muted/60'
                key={source.id}
                onClick={() => focusNode(source.id)}
                type='button'
              >
                <span className='truncate font-medium'>{source.label}</span>
                <ArrowRight className='size-3.5 shrink-0 text-muted-foreground' />
              </button>
            ))}
          </div>
        )}
      </div>

      {pairedParallel && (
        <div className='flex items-center justify-between gap-2 rounded-md border bg-muted/20 px-2.5 py-2 text-xs'>
          <span className='inline-flex items-center gap-1.5 text-muted-foreground'>
            <GitFork className='size-3.5' />
            对应并行起点
          </span>
          <button
            className='inline-flex items-center gap-1 font-medium text-foreground hover:underline'
            onClick={() => focusNode(pairedParallel.id)}
            type='button'
          >
            <span className='max-w-36 truncate'>{pairedParallel.label}</span>
            <ArrowRight className='size-3 text-muted-foreground' />
          </button>
        </div>
      )}

      <Accordion type='multiple'>
        <AccordionItem className='border-b-0' value='join-output-schema'>
          <AccordionTrigger className='py-2 text-xs font-medium'>
            汇总输出字段
            {(config.outputSchema?.length ?? 0) > 0 && (
              <span className='ms-1 text-muted-foreground font-normal'>
                （{config.outputSchema?.length}）
              </span>
            )}
          </AccordionTrigger>
          <AccordionContent>
            <SchemaBuilder
              addLabel='添加汇总字段'
              onChange={(nextSchema) =>
                updateNodeOutputSchema(nodeId, nextSchema)
              }
              schema={config.outputSchema ?? []}
            />
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </div>
  )
}
