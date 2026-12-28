import { Check, ChevronsUpDown, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type {
  BusinessNodeConfig,
  ConditionRule,
  JsonValue,
  LoopOutputMapping,
  LoopVariableConfig,
  VisibleVariable,
} from '@workbench-workflow/contracts'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { Badge } from '@/components/ui/badge'
import { InfoTooltip } from '@/components/info-tooltip'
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
  Field,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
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
import { FieldIdentifierPopover } from '../components/field-identifier-popover'
import { SchemaBuilder } from '../components/schema-builder'
import {
  formatVariableLabel,
  formatVariableType,
} from '../components/variable-picker'
import {
  generateFieldIdentifier,
  shouldAutoSyncIdentifier,
} from '../lib/field-identifier'
import {
  useLoopBodyVariables,
  useVisibleVariables,
  useWorkflowEditorStore,
} from '../store/workflow-editor-store'
import {
  variableToValueExpr,
  VisualRuleEditor,
} from './condition-branches-editor'

type LoopConfig = Extract<BusinessNodeConfig, { kind: 'loop' }>

const FIELD_TYPES: Array<{
  value: LoopVariableConfig['type']
  label: string
}> = [
  { value: 'string', label: '文本' },
  { value: 'number', label: '数字' },
  { value: 'boolean', label: '是/否' },
  { value: 'object', label: '对象' },
  { value: 'array', label: '列表' },
]

function literalToText(value: JsonValue): string {
  if (typeof value === 'string') return value
  return JSON.stringify(value) ?? ''
}

function parseInitialValueInput(
  text: string,
  type: LoopVariableConfig['type']
): JsonValue {
  const trimmed = text.trim()
  if (trimmed.startsWith('${') && trimmed.endsWith('}')) {
    return trimmed
  }
  if (trimmed === '') {
    if (type === 'number') return 0
    if (type === 'boolean') return false
    if (type === 'array') return []
    if (type === 'object') return {}
    return ''
  }
  if (type === 'number') {
    const num = Number(trimmed)
    return Number.isFinite(num) ? num : text
  }
  if (type === 'boolean') {
    if (trimmed === 'true') return true
    if (trimmed === 'false') return false
    return text
  }
  if (type === 'object' || type === 'array') {
    try {
      return JSON.parse(trimmed) as JsonValue
    } catch {
      return text
    }
  }
  return text
}

function LoopVariablePicker({
  valueToken,
  variables,
  preferArrays = false,
  placeholder,
  emptyText,
  onSelect,
}: {
  valueToken: string
  variables: VisibleVariable[]
  preferArrays?: boolean
  placeholder: string
  emptyText?: string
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
          <CommandInput className='h-8 text-xs' placeholder='搜索可用字段…' />
          <CommandList>
            <CommandEmpty className='py-4 text-center text-xs text-muted-foreground'>
              {variables.length === 0
                ? (emptyText ?? '暂无可用字段')
                : '未找到匹配字段'}
            </CommandEmpty>
            <CommandGroup>
              {sortedVariables.map((variable) => (
                <CommandItem
                  key={`${variable.source}:${variable.token}`}
                  onSelect={() => {
                    onSelect(variable)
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
 * 循环节点配置（面向业务人员的多 Agent 闭环迭代编排）：
 * - 循环方式（按条件重复 / 逐项遍历列表）
 * - 条件模式下直接用自然语言规则构建器设置「退出条件」，可直接选取循环体内部 Agent 的结构化输出
 * - 支持可视化配置跨轮传递变量（初始值 + 每轮更新来源）、最大轮次与达上限策略（默认终止并标记失败）
 * - 支持循环输出映射，将最后一轮有效结果输出给下游节点
 * - 底层 JS 表达式与原始输出结构收入折叠「高级设置」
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
  const upstreamVariables = useVisibleVariables(nodeId)
  const loopBodyVariables = useLoopBodyVariables(nodeId)

  const childNodes = canvas.nodes.filter((node) => node.parentId === nodeId)
  const loopVars = config.variables ?? []
  const outputMappings = config.outputMappings ?? []
  const onMaxExceeded = config.onMaxIterationsExceeded ?? 'fail'

  const exitCandidateVars =
    loopBodyVariables.length > 0 ? loopBodyVariables : upstreamVariables

  const hasLegacyCondition =
    config.mode === 'condition' &&
    !config.exitCondition &&
    (config.condition ?? '').trim().length > 0

  const initExitCondition = () => {
    const preferredVar =
      loopBodyVariables.find(
        (v) =>
          v.type === 'boolean' ||
          v.path.includes('approved') ||
          v.path.includes('passed')
      ) ?? exitCandidateVars[0]
    const nextRule: ConditionRule = {
      combinator: 'all',
      conditions: [
        {
          left: preferredVar
            ? variableToValueExpr(preferredVar)
            : { kind: 'literal', value: '' },
          operator: 'eq',
          right: {
            kind: 'literal',
            value: preferredVar?.type === 'boolean' ? true : '',
          },
        },
      ],
    }
    updateNodeConfig(nodeId, {
      ...config,
      exitCondition: nextRule,
      condition: undefined,
    })
  }

  const addLoopVariable = () => {
    const names = new Set(loopVars.map((item) => item.name))
    let idx = loopVars.length + 1
    let name = `var_${idx}`
    while (names.has(name)) {
      idx += 1
      name = `var_${idx}`
    }
    const nextVar: LoopVariableConfig = {
      name,
      label: `跨轮变量 ${idx}`,
      type: 'string',
      initialValue: '',
      updateValue: '',
    }
    updateNodeConfig(nodeId, {
      ...config,
      variables: [...loopVars, nextVar],
    })
  }

  const updateLoopVariable = (
    index: number,
    patch: Partial<LoopVariableConfig>
  ) => {
    updateNodeConfig(nodeId, {
      ...config,
      variables: loopVars.map((item, idx) =>
        idx === index ? { ...item, ...patch } : item
      ),
    })
  }

  const removeLoopVariable = (index: number) => {
    updateNodeConfig(nodeId, {
      ...config,
      variables: loopVars.filter((_, idx) => idx !== index),
    })
  }

  const addOutputMapping = () => {
    const names = new Set(outputMappings.map((item) => item.name))
    let idx = outputMappings.length + 1
    let name = `output_${idx}`
    while (names.has(name)) {
      idx += 1
      name = `output_${idx}`
    }
    const firstInner = loopBodyVariables[0]
    const nextMapping: LoopOutputMapping = {
      name,
      label: firstInner?.description || `循环输出 ${idx}`,
      type:
        firstInner &&
        ['string', 'number', 'boolean', 'object', 'array'].includes(
          firstInner.type
        )
          ? (firstInner.type as LoopOutputMapping['type'])
          : 'string',
      value: firstInner?.token ?? '',
    }
    updateNodeConfig(nodeId, {
      ...config,
      outputMappings: [...outputMappings, nextMapping],
    })
  }

  const updateOutputMapping = (
    index: number,
    patch: Partial<LoopOutputMapping>
  ) => {
    updateNodeConfig(nodeId, {
      ...config,
      outputMappings: outputMappings.map((item, idx) =>
        idx === index ? { ...item, ...patch } : item
      ),
    })
  }

  const removeOutputMapping = (index: number) => {
    updateNodeConfig(nodeId, {
      ...config,
      outputMappings: outputMappings.filter((_, idx) => idx !== index),
    })
  }

  return (
    <div className='flex flex-col gap-5' data-testid='loop-node-editor'>
      <p className='text-xs leading-relaxed text-muted-foreground'>
        逐条处理数据时选择列表遍历。多轮修改时设置退出条件和次数上限，用跨轮变量保留上轮意见。
      </p>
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
            <ToggleGroupItem className='text-xs' value='condition'>
              按条件重复
            </ToggleGroupItem>
            <ToggleGroupItem className='text-xs' value='collection'>
              逐项遍历列表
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
              emptyText='请先连接上游步骤或配置启动列表参数'
              onSelect={(variable) =>
                updateNodeConfig(nodeId, {
                  ...config,
                  collection: variable.token,
                })
              }
              placeholder='选择上游列表字段'
              preferArrays
              valueToken={config.collection ?? ''}
              variables={upstreamVariables}
            />
          </Field>
        ) : (
          <Field className='gap-1.5' data-testid='loop-exit-condition-section'>
            <div className='flex items-center justify-between gap-2'>
              <FieldLabel className='text-xs'>
                满足以下条件时退出循环
              </FieldLabel>
              {!config.exitCondition && (
                <Button
                  className='h-7 px-2 text-xs'
                  data-testid='loop-init-exit-condition'
                  onClick={initExitCondition}
                  size='sm'
                  type='button'
                  variant='outline'
                >
                  <Plus className='size-3.5' />
                  设置退出条件
                </Button>
              )}
            </div>

            {config.exitCondition ? (
              <VisualRuleEditor
                onChange={(exitCondition) =>
                  updateNodeConfig(nodeId, {
                    ...config,
                    exitCondition,
                  })
                }
                placeholder='选择循环内步骤的输出字段'
                rule={config.exitCondition}
                variables={exitCandidateVars}
              />
            ) : hasLegacyCondition ? (
              <div className='flex flex-col gap-2 rounded-md border bg-muted/25 px-2.5 py-2 text-xs text-muted-foreground'>
                <span>
                  当前使用高级自定义表达式控制循环，可在下方「高级设置」查看，或点击右上角切换为可视化退出条件。
                </span>
              </div>
            ) : (
              <p className='rounded-md border border-dashed px-2.5 py-2 text-xs text-muted-foreground'>
                暂无退出条件
              </p>
            )}
          </Field>
        )}

        <div className='grid grid-cols-2 gap-2.5'>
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
          </Field>

          {config.mode === 'condition' && (
            <Field className='gap-1.5'>
              <div className='flex items-center gap-1'>
                <FieldLabel className='text-xs'>达到上限仍未通过时</FieldLabel>
                <InfoTooltip
                  content={
                    onMaxExceeded === 'fail'
                      ? '安全默认：达到最大轮次仍未满足退出条件时，直接终止流程并标记失败，避免未通过审核的结果进入下游审批。'
                      : '已设为放行：达到最大轮次后将携带最后一轮结果继续执行后续步骤。'
                  }
                />
              </div>
              <Select
                onValueChange={(value) => {
                  if (value === 'fail' || value === 'continue') {
                    updateNodeConfig(nodeId, {
                      ...config,
                      onMaxIterationsExceeded: value,
                    })
                  }
                }}
                value={onMaxExceeded}
              >
                <SelectTrigger
                  aria-label='达到上限仍未通过策略'
                  className='h-8 text-xs'
                  data-testid='loop-max-exceeded-select'
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='fail'>终止并标记失败</SelectItem>
                  <SelectItem value='continue'>继续执行下游</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          )}
        </div>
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
                <span className='truncate tabular-nums'>
                  {index + 1}. {child.label}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 跨轮传递变量 */}
      <div
        className='flex flex-col gap-2 border-t pt-4'
        data-testid='loop-variables-section'
      >
        <div className='flex items-center justify-between gap-2'>
          <div className='flex items-center gap-1'>
            <span className='text-xs font-medium'>
              跨轮传递变量
              {loopVars.length > 0 ? `（${loopVars.length}）` : ''}
            </span>
            <InfoTooltip content='每轮结束后自动更新，供下一轮 Agent 引用（如上轮结果、审核意见）。' />
          </div>
          <Button
            className='h-7 shrink-0 px-2 text-xs'
            data-testid='loop-add-variable'
            onClick={addLoopVariable}
            size='sm'
            type='button'
            variant='outline'
          >
            <Plus className='size-3.5' />
            添加变量
          </Button>
        </div>

        {loopVars.length === 0 ? (
          <p className='rounded-md border border-dashed px-2.5 py-2 text-xs text-muted-foreground'>
            暂无跨轮变量
          </p>
        ) : (
          <div className='flex flex-col gap-2.5'>
            {loopVars.map((item, idx) => {
              const initText =
                item.initialValue !== undefined
                  ? literalToText(item.initialValue)
                  : ''
              const initIsRef =
                typeof item.initialValue === 'string' &&
                item.initialValue.trim().startsWith('${')

              return (
                <div
                  className='flex flex-col gap-2 rounded-md border bg-muted/15 p-2.5'
                  data-testid={`loop-var-row-${idx}`}
                  key={idx}
                >
                  <div className='flex items-center gap-1.5'>
                    <Input
                      aria-label='变量中文名称'
                      className='h-7 min-w-0 flex-1 text-xs'
                      onChange={(e) => {
                        const nextLabel = e.target.value
                        const siblingNames = loopVars
                          .filter((_, i) => i !== idx)
                          .map((v) => v.name)
                        const patch: Partial<LoopVariableConfig> = {
                          label: nextLabel,
                        }
                        if (
                          shouldAutoSyncIdentifier({
                            currentName: item.name,
                            prevLabel: item.label,
                            fallbackPrefix: 'var',
                          })
                        ) {
                          patch.name = generateFieldIdentifier(
                            nextLabel,
                            siblingNames,
                            'var'
                          )
                        }
                        updateLoopVariable(idx, patch)
                      }}
                      placeholder='业务名称（如 审核意见）'
                      value={item.label ?? item.name}
                    />
                    <Select
                      onValueChange={(value) =>
                        updateLoopVariable(idx, {
                          type: value as LoopVariableConfig['type'],
                        })
                      }
                      value={item.type}
                    >
                      <SelectTrigger className='h-7 w-[72px] shrink-0 px-2 text-xs'>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {FIELD_TYPES.map((t) => (
                          <SelectItem key={t.value} value={t.value}>
                            {t.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FieldIdentifierPopover
                      canRegenerate={Boolean((item.label ?? item.name).trim())}
                      name={item.name}
                      onNameChange={(nextName) =>
                        updateLoopVariable(idx, { name: nextName })
                      }
                      onRegenerate={() => {
                        const siblingNames = loopVars
                          .filter((_, i) => i !== idx)
                          .map((v) => v.name)
                        updateLoopVariable(idx, {
                          name: generateFieldIdentifier(
                            item.label ?? item.name,
                            siblingNames,
                            'var'
                          ),
                        })
                      }}
                      triggerLabel={`设置变量 ${item.label || item.name} 标识`}
                    />
                    <Button
                      aria-label={`移除变量 ${item.label || item.name}`}
                      className='size-7 shrink-0 text-muted-foreground hover:text-destructive'
                      onClick={() => removeLoopVariable(idx)}
                      size='icon'
                      type='button'
                      variant='ghost'
                    >
                      <Trash2 className='size-3.5' />
                    </Button>
                  </div>

                  <div className='flex flex-col gap-1'>
                    <div className='flex items-center justify-between gap-2'>
                      <span className='text-[11px] text-muted-foreground'>
                        第 1 轮初始值
                      </span>
                      <button
                        className='text-[11px] text-primary hover:underline'
                        onClick={() =>
                          updateLoopVariable(idx, {
                            initialValue: initIsRef
                              ? ''
                              : (upstreamVariables[0]?.token ?? ''),
                          })
                        }
                        type='button'
                      >
                        {initIsRef ? '改为手填默认值' : '引用上游字段'}
                      </button>
                    </div>
                    {initIsRef ? (
                      <LoopVariablePicker
                        emptyText='暂无上游字段'
                        onSelect={(v) =>
                          updateLoopVariable(idx, { initialValue: v.token })
                        }
                        placeholder='选择上游初始字段'
                        valueToken={initText}
                        variables={upstreamVariables}
                      />
                    ) : (
                      <Input
                        aria-label='变量初始值'
                        className='h-8 text-xs'
                        onChange={(e) =>
                          updateLoopVariable(idx, {
                            initialValue: parseInitialValueInput(
                              e.target.value,
                              item.type
                            ),
                          })
                        }
                        placeholder='留空或输入默认值（支持 ${...}）'
                        value={initText}
                      />
                    )}
                  </div>

                  <div className='flex flex-col gap-1'>
                    <span className='text-[11px] text-muted-foreground'>
                      每轮结束后更新为
                    </span>
                    <LoopVariablePicker
                      emptyText='请先在循环体内添加步骤并定义输出字段'
                      onSelect={(v) =>
                        updateLoopVariable(idx, { updateValue: v.token })
                      }
                      placeholder='选择循环体内部步骤的输出字段'
                      valueToken={
                        typeof item.updateValue === 'string'
                          ? item.updateValue
                          : ''
                      }
                      variables={loopBodyVariables}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* 循环输出映射 */}
      <div
        className='flex flex-col gap-2 border-t pt-4'
        data-testid='loop-output-mappings-section'
      >
        <div className='flex items-center justify-between gap-2'>
          <div className='flex items-center gap-1'>
            <span className='text-xs font-medium'>
              循环输出映射
              {outputMappings.length > 0 ? `（${outputMappings.length}）` : ''}
            </span>
            <InfoTooltip content='退出循环时，将最后一轮有效结果输出给下游节点引用。' />
          </div>
          <Button
            className='h-7 shrink-0 px-2 text-xs'
            data-testid='loop-add-output-mapping'
            onClick={addOutputMapping}
            size='sm'
            type='button'
            variant='outline'
          >
            <Plus className='size-3.5' />
            添加输出
          </Button>
        </div>

        {outputMappings.length === 0 ? (
          <p className='rounded-md border border-dashed px-2.5 py-2 text-xs text-muted-foreground'>
            暂无循环输出
          </p>
        ) : (
          <div className='flex flex-col gap-2'>
            {outputMappings.map((mapping, idx) => (
              <div
                className='flex flex-col gap-1.5 rounded-md border bg-muted/15 p-2.5'
                data-testid={`loop-output-row-${idx}`}
                key={idx}
              >
                <div className='flex items-center gap-1.5'>
                  <Input
                    aria-label='输出中文名称'
                    className='h-7 min-w-0 flex-1 text-xs'
                    onChange={(e) => {
                      const nextLabel = e.target.value
                      const siblingNames = outputMappings
                        .filter((_, i) => i !== idx)
                        .map((m) => m.name)
                      const patch: Partial<LoopOutputMapping> = {
                        label: nextLabel,
                      }
                      if (
                        shouldAutoSyncIdentifier({
                          currentName: mapping.name,
                          prevLabel: mapping.label,
                          fallbackPrefix: 'loop_out',
                        })
                      ) {
                        patch.name = generateFieldIdentifier(
                          nextLabel,
                          siblingNames,
                          'loop_out'
                        )
                      }
                      updateOutputMapping(idx, patch)
                    }}
                    placeholder='业务名称（如 最终报价）'
                    value={mapping.label ?? mapping.name}
                  />
                  <Select
                    onValueChange={(value) =>
                      updateOutputMapping(idx, {
                        type: value as LoopOutputMapping['type'],
                      })
                    }
                    value={mapping.type}
                  >
                    <SelectTrigger className='h-7 w-[72px] shrink-0 px-2 text-xs'>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {FIELD_TYPES.map((t) => (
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
                      updateOutputMapping(idx, { name: nextName })
                    }
                    onRegenerate={() => {
                      const siblingNames = outputMappings
                        .filter((_, i) => i !== idx)
                        .map((m) => m.name)
                      updateOutputMapping(idx, {
                        name: generateFieldIdentifier(
                          mapping.label ?? mapping.name,
                          siblingNames,
                          'loop_out'
                        ),
                      })
                    }}
                    triggerLabel={`设置输出 ${mapping.label || mapping.name} 标识`}
                  />
                  <Button
                    aria-label={`移除输出 ${mapping.label || mapping.name}`}
                    className='size-7 shrink-0 text-muted-foreground hover:text-destructive'
                    onClick={() => removeOutputMapping(idx)}
                    size='icon'
                    type='button'
                    variant='ghost'
                  >
                    <Trash2 className='size-3.5' />
                  </Button>
                </div>

                <LoopVariablePicker
                  emptyText='请先在循环体内添加步骤并定义输出字段'
                  onSelect={(v) =>
                    updateOutputMapping(idx, {
                      value: v.token,
                      ...(mapping.name.startsWith('output_') && v.path.length > 0
                        ? { name: v.path[v.path.length - 1] }
                        : {}),
                    })
                  }
                  placeholder='选择循环体内部步骤的输出字段'
                  valueToken={
                    typeof mapping.value === 'string' ? mapping.value : ''
                  }
                  variables={loopBodyVariables}
                />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 高级设置（仅用于兼容历史自定义表达式或额外声明输出字段） */}
      <Accordion className='border-t pt-1' type='multiple'>
        <AccordionItem className='border-b-0' value='loop-advanced'>
          <AccordionTrigger className='py-2 text-xs font-medium'>
            高级设置
          </AccordionTrigger>
          <AccordionContent className='flex flex-col gap-4 pt-1'>
            {config.mode === 'condition' && (
              <Field className='gap-1.5'>
                <FieldLabel className='text-xs' htmlFor='loop-custom-expr'>
                  自定义继续循环表达式（兼容历史配置）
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
                  placeholder='当已配置上方可视化退出条件时，此处无需填写'
                  rows={2}
                  value={config.condition ?? ''}
                />
              </Field>
            )}
            <div className='flex flex-col gap-1.5'>
              <span className='text-xs font-medium'>补充输出结构声明</span>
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
