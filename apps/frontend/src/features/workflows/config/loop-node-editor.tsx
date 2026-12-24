import { Check, ChevronsUpDown, Plus } from 'lucide-react'
import { useState } from 'react'
import type {
  BusinessNodeConfig,
  VisibleVariable,
} from '@workbench-workflow/contracts'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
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
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'
import { SchemaBuilder } from '../components/schema-builder'
import {
  formatVariableLabel,
  formatVariableType,
} from '../components/variable-picker'
import {
  buildSimpleLoopExpression,
  conductorPathToToken,
  parseSimpleLoopExpression,
  tokenToConductorPath,
  type SimpleLoopOperator,
} from '../lib/loop-condition'
import {
  useVisibleVariables,
  useWorkflowEditorStore,
} from '../store/workflow-editor-store'

type LoopConfig = Extract<BusinessNodeConfig, { kind: 'loop' }>

const LOOP_OPERATORS: Array<{ value: SimpleLoopOperator; label: string }> = [
  { value: 'eq', label: '等于' },
  { value: 'neq', label: '不等于' },
  { value: 'gt', label: '大于' },
  { value: 'gte', label: '大于等于' },
  { value: 'lt', label: '小于' },
  { value: 'lte', label: '小于等于' },
]

function LoopVariablePicker({
  valueToken,
  variables,
  preferArrays = false,
  placeholder,
  onSelect,
}: {
  valueToken: string
  variables: VisibleVariable[]
  preferArrays?: boolean
  placeholder: string
  onSelect: (variable: VisibleVariable) => void
}) {
  const [open, setOpen] = useState(false)
  const matched = variables.find((v) => v.token === valueToken)

  const sortedVariables = preferArrays
    ? [
        ...variables.filter((v) => v.type === 'array'),
        ...variables.filter((v) => v.type !== 'array'),
      ]
    : variables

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
              : valueToken
                ? valueToken
                : placeholder}
          </span>
          <ChevronsUpDown className='ml-1 size-3.5 shrink-0 opacity-50' />
        </Button>
      </PopoverTrigger>
      <PopoverContent align='start' className='w-72 p-0'>
        <Command>
          <CommandInput className='h-8 text-xs' placeholder='搜索上游字段…' />
          <CommandList>
            <CommandEmpty className='py-4 text-center text-xs text-muted-foreground'>
              {variables.length === 0 ? '暂无上游字段' : '未找到匹配字段'}
            </CommandEmpty>
            <CommandGroup>
              {sortedVariables.map((variable) => (
                <CommandItem
                  key={`${variable.source}:${variable.token}`}
                  onSelect={() => {
                    onSelect(variable)
                    setOpen(false)
                  }}
                  value={`${formatVariableLabel(variable)} ${variable.path}`}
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
                  <Badge
                    className='h-4 px-1 text-[10px]'
                    variant={
                      preferArrays && variable.type === 'array'
                        ? 'secondary'
                        : 'outline'
                    }
                  >
                    {formatVariableType(variable)}
                  </Badge>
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
 * 循环节点配置：
 * - 模式切换（逐项遍历列表 / 按条件重复）
 * - 列表模式提供数组优先变量选择器与循环内变量提示
 * - 条件模式提供轻量单规则构建器，复杂 JS 表达式收入折叠的高级设置
 * - 最大循环次数使用极简数字输入，不用 Slider
 */
export function LoopNodeEditor({
  nodeId,
  config,
}: {
  nodeId: string
  config: LoopConfig
}) {
  const {
    canvas,
    updateNodeConfig,
    updateNodeOutputSchema,
    addNodeToLoop,
    focusNode,
  } = useWorkflowEditorStore()
  const variables = useVisibleVariables(nodeId)

  const childNodes = canvas.nodes.filter((node) => node.parentId === nodeId)
  const parsedRule = parseSimpleLoopExpression(config.condition ?? '')
  const hasCustomExpression =
    config.mode === 'condition' &&
    (config.condition ?? '').trim().length > 0 &&
    parsedRule === null

  const currentLeftToken = parsedRule
    ? conductorPathToToken(parsedRule.lhsPath)
    : ''

  const updateSimpleRule = (patch: {
    lhsPath?: string
    operator?: SimpleLoopOperator
    value?: string
  }) => {
    const base = parsedRule ?? {
      lhsPath: '',
      operator: 'eq' as SimpleLoopOperator,
      value: '',
    }
    const nextLhsPath = patch.lhsPath ?? base.lhsPath
    const nextOperator = patch.operator ?? base.operator
    const nextValue = patch.value ?? base.value
    if (!nextLhsPath) return
    const expression = buildSimpleLoopExpression({
      lhsPath: nextLhsPath,
      operator: nextOperator,
      value: nextValue,
    })
    updateNodeConfig(nodeId, { ...config, condition: expression })
  }

  return (
    <div className='flex flex-col gap-4' data-testid='loop-node-editor'>
      <FieldGroup className='gap-4'>
        <Field className='gap-1.5'>
          <FieldLabel className='text-xs'>循环方式</FieldLabel>
          <ToggleGroup
            className='grid w-full grid-cols-2'
            onValueChange={(value) => {
              if (value === 'collection' || value === 'condition') {
                updateNodeConfig(nodeId, { ...config, mode: value })
              }
            }}
            size='sm'
            type='single'
            value={config.mode}
            variant='outline'
          >
            <ToggleGroupItem className='text-xs' value='collection'>
              逐项遍历列表
            </ToggleGroupItem>
            <ToggleGroupItem className='text-xs' value='condition'>
              按条件重复
            </ToggleGroupItem>
          </ToggleGroup>
        </Field>

        {config.mode === 'collection' ? (
          <Field className='gap-1.5'>
            <FieldLabel className='text-xs'>
              要遍历的列表
              <span className='text-destructive'>*</span>
            </FieldLabel>
            <LoopVariablePicker
              onSelect={(variable) =>
                updateNodeConfig(nodeId, {
                  ...config,
                  collection: variable.token,
                })
              }
              placeholder='选择上游列表字段'
              preferArrays
              valueToken={config.collection ?? ''}
              variables={variables}
            />
            <FieldDescription className='text-[11px]'>
              循环体内部可通过 @ 直接引用「当前项」与「当前序号」。
            </FieldDescription>
          </Field>
        ) : (
          <Field className='gap-1.5'>
            <FieldLabel className='text-xs'>继续循环条件</FieldLabel>
            {hasCustomExpression ? (
              <p className='rounded-md border bg-muted/25 px-2.5 py-2 text-xs text-muted-foreground'>
                当前使用自定义循环表达式，可在下方「高级设置」中编辑。
              </p>
            ) : (
              <div className='flex flex-col gap-1.5 rounded-md border bg-muted/20 p-2'>
                <LoopVariablePicker
                  onSelect={(variable) => {
                    const path = tokenToConductorPath(variable.token)
                    if (path) {
                      updateSimpleRule({ lhsPath: path })
                    }
                  }}
                  placeholder='选择判断字段'
                  valueToken={currentLeftToken}
                  variables={variables}
                />
                <div className='flex items-center gap-1.5'>
                  <Select
                    onValueChange={(value) =>
                      updateSimpleRule({
                        operator: value as SimpleLoopOperator,
                      })
                    }
                    value={parsedRule?.operator ?? 'eq'}
                  >
                    <SelectTrigger
                      aria-label='循环条件比较方式'
                      className='h-8 w-[104px] shrink-0 text-xs'
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {LOOP_OPERATORS.map((op) => (
                        <SelectItem key={op.value} value={op.value}>
                          {op.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Input
                    aria-label='循环条件对比值'
                    className='h-8 min-w-0 flex-1 text-xs'
                    onChange={(event) =>
                      updateSimpleRule({ value: event.target.value })
                    }
                    placeholder='对比值（如 true 或 10）'
                    value={parsedRule?.value ?? ''}
                  />
                </div>
              </div>
            )}
          </Field>
        )}

        <Field className='gap-1.5'>
          <FieldLabel className='text-xs' htmlFor='loop-max-iterations'>
            最大循环次数
          </FieldLabel>
          <Input
            className='h-8 tabular-nums'
            id='loop-max-iterations'
            max={1000}
            min={1}
            onChange={(event) => {
              const parsed = Number(event.target.value)
              if (Number.isFinite(parsed) && parsed >= 1) {
                updateNodeConfig(nodeId, {
                  ...config,
                  maxIterations: Math.min(1000, Math.floor(parsed)),
                })
              }
            }}
            type='number'
            value={config.maxIterations}
          />
          <FieldDescription className='text-[11px]'>
            达到上限后自动停止循环，防止无限执行。
          </FieldDescription>
        </Field>
      </FieldGroup>

      {/* 循环体步骤摘要与快速添加 */}
      <div className='flex flex-col gap-1.5'>
        <div className='flex items-center justify-between'>
          <span className='text-xs font-medium'>
            循环体步骤（{childNodes.length}）
          </span>
          <Button
            className='h-7 px-2 text-xs'
            onClick={() => addNodeToLoop(nodeId, 'agent')}
            size='sm'
            type='button'
            variant='outline'
          >
            <Plus className='size-3.5' />
            添加步骤
          </Button>
        </div>
        {childNodes.length === 0 ? (
          <p className='text-xs text-muted-foreground'>
            循环体内暂无步骤，点击“添加步骤”将自动闭环连线。
          </p>
        ) : (
          <div className='flex flex-col gap-1'>
            {childNodes.map((child, index) => (
              <button
                className='flex items-center justify-between rounded-md border px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-muted/60'
                key={child.id}
                onClick={() => focusNode(child.id)}
                type='button'
              >
                <span className='truncate'>
                  {index + 1}. {child.label}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 仅在确实有高级选项时展示折叠区 */}
      <Accordion type='multiple'>
        <AccordionItem className='border-b-0' value='loop-advanced'>
          <AccordionTrigger className='py-2 text-xs font-medium'>
            高级设置
          </AccordionTrigger>
          <AccordionContent className='flex flex-col gap-4 pt-1'>
            {config.mode === 'condition' && (
              <Field className='gap-1.5'>
                <FieldLabel className='text-xs' htmlFor='loop-custom-expr'>
                  自定义循环表达式
                </FieldLabel>
                <Textarea
                  className='font-mono text-xs'
                  id='loop-custom-expr'
                  onChange={(event) => {
                    const next = event.target.value
                    updateNodeConfig(nodeId, {
                      ...config,
                      condition: next.length > 0 ? next : undefined,
                    })
                  }}
                  placeholder="$.node_1.status !== 'done'"
                  rows={2}
                  value={config.condition ?? ''}
                />
              </Field>
            )}
            <div className='flex flex-col gap-1.5'>
              <span className='text-xs font-medium'>循环汇总输出字段</span>
              <SchemaBuilder
                addLabel='添加输出字段'
                onChange={(nextSchema) =>
                  updateNodeOutputSchema(nodeId, nextSchema)
                }
                schema={config.outputSchema ?? []}
              />
            </div>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </div>
  )
}
