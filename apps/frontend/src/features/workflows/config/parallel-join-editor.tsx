import {
  AlertCircle,
  ArrowRight,
  Check,
  ChevronsUpDown,
  GitFork,
  GitMerge,
  Lock,
  Plus,
  Trash2,
} from 'lucide-react'
import { useState } from 'react'
import type {
  BusinessNodeConfig,
  NodeOutputMapping,
  VisibleVariable,
} from '@workbench-workflow/contracts'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { InfoTooltip } from '@/components/info-tooltip'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { FieldIdentifierPopover } from '../components/field-identifier-popover'
import { SchemaBuilder } from '../components/schema-builder'
import {
  generateFieldIdentifier,
  shouldAutoSyncIdentifier,
} from '../lib/field-identifier'
import {
  formatVariableLabel,
  formatVariableType,
} from '../components/variable-picker'
import {
  findPairedJoinForParallel,
  findPairedParallelForJoin,
} from '../lib/data-flow'
import {
  useJoinBranchVariables,
  useWorkflowEditorStore,
} from '../store/workflow-editor-store'

type JoinConfig = Extract<BusinessNodeConfig, { kind: 'join' }>

const OUTPUT_TYPES: Array<{
  value: NonNullable<NodeOutputMapping['type']>
  label: string
}> = [
  { value: 'string', label: '文本' },
  { value: 'number', label: '数字' },
  { value: 'boolean', label: '是/否' },
  { value: 'object', label: '对象' },
  { value: 'array', label: '列表' },
]

function BranchVarPicker({
  token,
  variables,
  onChange,
}: {
  token: string
  variables: VisibleVariable[]
  onChange: (nextToken: string, picked: VisibleVariable) => void
}) {
  const [open, setOpen] = useState(false)
  const matched = variables.find((item) => item.token === token)

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button
          aria-expanded={open}
          className={cn(
            'h-8 w-full justify-between px-2.5 text-xs font-normal',
            !matched && 'text-muted-foreground'
          )}
          role='combobox'
          type='button'
          variant='outline'
        >
          <span className='truncate'>
            {matched
              ? formatVariableLabel(matched)
              : token
                ? token
                : '选择并行分支的输出字段'}
          </span>
          <ChevronsUpDown className='ml-1 size-3.5 shrink-0 opacity-50' />
        </Button>
      </PopoverTrigger>
      <PopoverContent align='start' className='w-72 p-0'>
        <Command>
          <CommandInput className='h-8 text-xs' placeholder='搜索并行分支输出…' />
          <CommandList>
            <CommandEmpty className='py-4 text-center text-xs text-muted-foreground'>
              {variables.length === 0
                ? '暂无可汇聚的分支输出，请先为并行分支节点配置输出字段'
                : '未找到匹配字段'}
            </CommandEmpty>
            <CommandGroup>
              {variables.map((variable) => (
                <CommandItem
                  key={`${variable.source}:${variable.token}`}
                  onSelect={() => {
                    onChange(variable.token, variable)
                    setOpen(false)
                  }}
                  value={`${formatVariableLabel(variable)} ${variable.path.join('.')}`}
                >
                  <Check
                    className={cn(
                      'size-3.5 shrink-0',
                      matched?.token === variable.token
                        ? 'opacity-100'
                        : 'opacity-0'
                    )}
                  />
                  <span className='min-w-0 flex-1 truncate text-xs'>
                    {formatVariableLabel(variable)}
                  </span>
                  <span className='shrink-0 text-[11px] text-muted-foreground'>
                    {formatVariableType(variable)}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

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
      <p className='text-xs leading-relaxed text-muted-foreground'>
        将互不依赖的任务放在不同分支，例如财务和法务同时审核。
      </p>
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
 * - 锁定“等待全部并行分支完成”（与 Conductor JOIN 语义严格一致）
 * - 主配置区提供「汇聚输出映射」：将各并行分支的结构化结果汇聚为统一输出，供下游节点直接引用
 */
export function JoinNodeEditor({
  nodeId,
  config,
}: {
  nodeId: string
  config: JoinConfig
}) {
  const { canvas, focusNode, updateNodeConfig, updateNodeOutputSchema } =
    useWorkflowEditorStore()
  const branchVariables = useJoinBranchVariables(nodeId)
  const outputMappings = config.outputMappings ?? []

  const incomingSources = canvas.edges
    .filter((edge) => edge.target === nodeId)
    .map((edge) => canvas.nodes.find((node) => node.id === edge.source))
    .filter((node): node is NonNullable<typeof node> => Boolean(node))

  const pairedParallelId = findPairedParallelForJoin(nodeId, canvas)
  const pairedParallel = pairedParallelId
    ? canvas.nodes.find((node) => node.id === pairedParallelId) ?? null
    : null

  const addMapping = () => {
    const names = new Set(outputMappings.map((item) => item.name))
    const unusedVar = branchVariables.find(
      (v) => !outputMappings.some((m) => m.value === v.token)
    )
    let idx = outputMappings.length + 1
    let name =
      unusedVar && unusedVar.path.length > 0
        ? unusedVar.path[unusedVar.path.length - 1]
        : `branch_out_${idx}`
    while (names.has(name)) {
      idx += 1
      name = `branch_out_${idx}`
    }
    const next: NodeOutputMapping = {
      name,
      label: unusedVar?.description || `汇聚结果 ${idx}`,
      type:
        unusedVar &&
        ['string', 'number', 'boolean', 'object', 'array'].includes(
          unusedVar.type
        )
          ? (unusedVar.type as NodeOutputMapping['type'])
          : 'string',
      value: unusedVar?.token ?? '',
    }
    updateNodeConfig(nodeId, {
      ...config,
      outputMappings: [...outputMappings, next],
    })
  }

  const updateMapping = (
    index: number,
    patch: Partial<NodeOutputMapping>
  ) => {
    updateNodeConfig(nodeId, {
      ...config,
      outputMappings: outputMappings.map((item, idx) =>
        idx === index ? { ...item, ...patch } : item
      ),
    })
  }

  const removeMapping = (index: number) => {
    updateNodeConfig(nodeId, {
      ...config,
      outputMappings: outputMappings.filter((_, idx) => idx !== index),
    })
  }

  return (
    <div className='flex flex-col gap-4' data-testid='join-node-editor'>
      <div className='flex items-center justify-between gap-2 rounded-md border bg-muted/25 px-3 py-2.5 text-xs'>
        <div className='flex items-center gap-2'>
          <Lock className='size-3.5 shrink-0 text-muted-foreground' />
          <span className='font-medium'>等待全部并行分支完成</span>
        </div>
        <InfoTooltip content='等待全部并行分支完成后汇总各分支产出，确保下游引用的数据完整一致。' />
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

      {/* 汇聚输出映射（主配置区） */}
      <div
        className='flex flex-col gap-2 border-t pt-4'
        data-testid='join-output-mappings-section'
      >
        <div className='flex items-center justify-between gap-2'>
          <div className='flex items-center gap-1'>
            <span className='text-xs font-medium'>
              汇聚输出映射
              {outputMappings.length > 0 ? `（${outputMappings.length}）` : ''}
            </span>
            <InfoTooltip content='配置后，直接下游智能体自动接收的汇聚成果只包含映射字段。用 @ 可以单独引用这些字段。' />
          </div>
          <Button
            className='h-7 shrink-0 px-2 text-xs'
            data-testid='join-add-output-mapping'
            onClick={addMapping}
            size='sm'
            type='button'
            variant='outline'
          >
            <Plus className='size-3.5' />
            添加汇聚输出
          </Button>
        </div>

        {outputMappings.length === 0 ? (
          <p className='rounded-md border border-dashed px-2.5 py-2 text-xs text-muted-foreground'>
            未配置映射时，自动接收会传入各分支的原始结果。只想传递部分字段时，请添加汇聚输出。
          </p>
        ) : (
          <div className='flex flex-col gap-2'>
            {outputMappings.map((mapping, idx) => (
              <div
                className='flex flex-col gap-1.5 rounded-md border bg-muted/15 p-2.5'
                data-testid={`join-output-row-${idx}`}
                key={idx}
              >
                <div className='flex items-center gap-1.5'>
                  <Input
                    aria-label='汇聚字段展示名'
                    className='h-7 min-w-0 flex-1 text-xs'
                    onChange={(e) => {
                      const nextLabel = e.target.value
                      const siblingNames = outputMappings
                        .filter((_, i) => i !== idx)
                        .map((m) => m.name)
                      const patch: Partial<NodeOutputMapping> = {
                        label: nextLabel,
                      }
                      if (
                        shouldAutoSyncIdentifier({
                          currentName: mapping.name,
                          prevLabel: mapping.label,
                          fallbackPrefix: 'branch_out',
                        })
                      ) {
                        patch.name = generateFieldIdentifier(
                          nextLabel,
                          siblingNames,
                          'branch_out'
                        )
                      }
                      updateMapping(idx, patch)
                    }}
                    placeholder='业务名称（如 外部调研）'
                    value={mapping.label ?? mapping.name}
                  />
                  <Select
                    onValueChange={(value) =>
                      updateMapping(idx, {
                        type: value as NodeOutputMapping['type'],
                      })
                    }
                    value={mapping.type ?? 'string'}
                  >
                    <SelectTrigger className='h-7 w-[72px] shrink-0 px-2 text-xs'>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {OUTPUT_TYPES.map((t) => (
                        <SelectItem key={t.value} value={t.value}>
                          {t.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FieldIdentifierPopover
                    canRegenerate={Boolean(
                      (mapping.label ?? mapping.name).trim()
                    )}
                    name={mapping.name}
                    onNameChange={(nextName) =>
                      updateMapping(idx, { name: nextName })
                    }
                    onRegenerate={() => {
                      const siblingNames = outputMappings
                        .filter((_, i) => i !== idx)
                        .map((m) => m.name)
                      updateMapping(idx, {
                        name: generateFieldIdentifier(
                          mapping.label ?? mapping.name,
                          siblingNames,
                          'branch_out'
                        ),
                      })
                    }}
                    triggerLabel={`设置汇聚输出 ${mapping.label || mapping.name} 标识`}
                  />
                  <Button
                    aria-label={`移除汇聚输出 ${mapping.label || mapping.name}`}
                    className='size-7 shrink-0 text-muted-foreground hover:text-destructive'
                    onClick={() => removeMapping(idx)}
                    size='icon'
                    type='button'
                    variant='ghost'
                  >
                    <Trash2 className='size-3.5' />
                  </Button>
                </div>

                <BranchVarPicker
                  onChange={(token, picked) => {
                    const lastPathLabel =
                      picked.pathLabels && picked.pathLabels.length > 0
                        ? picked.pathLabels[picked.pathLabels.length - 1]
                        : undefined
                    const pickedLabel = picked.label || lastPathLabel || ''
                    updateMapping(idx, {
                      value: token,
                      ...(!mapping.label?.trim() && pickedLabel
                        ? { label: pickedLabel }
                        : {}),
                      ...(mapping.name.startsWith('branch_out_') &&
                      picked.path.length > 0
                        ? { name: picked.path[picked.path.length - 1] }
                        : {}),
                    })
                  }}
                  token={typeof mapping.value === 'string' ? mapping.value : ''}
                  variables={branchVariables}
                />
              </div>
            ))}
          </div>
        )}
      </div>

      <Accordion className='border-t pt-1' type='multiple'>
        <AccordionItem className='border-b-0' value='join-output-schema'>
          <AccordionTrigger className='py-2 text-xs font-medium'>
            高级设置 · 补充输出声明
            {(config.outputSchema?.length ?? 0) > 0 && (
              <span className='ms-1 font-normal text-muted-foreground'>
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
