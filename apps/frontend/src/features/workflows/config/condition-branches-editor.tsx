import {
  AlertCircle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronsUpDown,
  Plus,
  Trash2,
} from 'lucide-react'
import { useState } from 'react'
import {
  compileStructuredRef,
  type ConditionBranchConfig,
  type ConditionOperand,
  type ConditionRule,
  type ComparisonOperator,
  type JsonValue,
  type ValueExpr,
  type VisibleVariable,
} from '@workbench-workflow/contracts'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'
import {
  formatVariableLabel,
  formatVariableType,
} from '../components/variable-picker'
import {
  useSelectedNodeId,
  useVisibleVariables,
  useWorkflowEditorStore,
} from '../store/workflow-editor-store'

const OPERATOR_OPTIONS: Array<{
  value: ComparisonOperator
  label: string
}> = [
  { value: 'eq', label: '等于' },
  { value: 'neq', label: '不等于' },
  { value: 'gt', label: '大于' },
  { value: 'gte', label: '大于等于' },
  { value: 'lt', label: '小于' },
  { value: 'lte', label: '小于等于' },
  { value: 'contains', label: '包含' },
  { value: 'notContains', label: '不包含' },
  { value: 'isEmpty', label: '为空' },
  { value: 'isNotEmpty', label: '不为空' },
  { value: 'in', label: '属于' },
  { value: 'notIn', label: '不属于' },
]

function isUnaryOperator(operator: ComparisonOperator): boolean {
  return operator === 'isEmpty' || operator === 'isNotEmpty'
}

function variableToValueExpr(variable: VisibleVariable): ValueExpr {
  switch (variable.source) {
    case 'workflowInput':
      return { kind: 'workflowInput', path: variable.path }
    case 'nodeOutput':
      return {
        kind: 'nodeOutput',
        nodeId: variable.nodeId || '',
        path: variable.path,
      }
    case 'loopItem':
      return {
        kind: 'loopItem',
        loopNodeId: variable.nodeId || '',
        path: variable.path,
      }
    case 'loopIndex':
      return { kind: 'loopIndex', loopNodeId: variable.nodeId || '' }
  }
}

function literalToInput(value: JsonValue): string {
  if (typeof value === 'string') return value
  return JSON.stringify(value) ?? ''
}

function parseLiteralInput(text: string): JsonValue {
  const trimmed = text.trim()
  if (trimmed === '') return ''
  try {
    return JSON.parse(trimmed) as JsonValue
  } catch {
    return text
  }
}

function VariableSelectCombobox({
  value,
  variables,
  disabled,
  placeholder = '选择上游数据',
  onChange,
}: {
  value: ValueExpr
  variables: VisibleVariable[]
  disabled?: boolean
  placeholder?: string
  onChange: (value: ValueExpr) => void
}) {
  const [open, setOpen] = useState(false)
  const refToken = value.kind === 'literal' ? '' : compileStructuredRef(value)
  const matched = variables.find((item) => item.token === refToken)

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button
          aria-expanded={open}
          className={cn(
            'h-8 min-w-0 flex-1 justify-between px-2.5 text-xs font-normal',
            !matched && 'text-muted-foreground',
            value.kind !== 'literal' && !matched && refToken && 'border-destructive text-destructive'
          )}
          disabled={disabled}
          role='combobox'
          type='button'
          variant='outline'
        >
          <span className='truncate'>
            {matched
              ? formatVariableLabel(matched)
              : refToken
                ? '上游字段已失效，请重选'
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
              {variables.length === 0
                ? '暂无可用的上游字段，请先连接上游步骤'
                : '未找到匹配字段'}
            </CommandEmpty>
            <CommandGroup>
              {variables.map((variable) => (
                <CommandItem
                  key={`${variable.source}:${variable.token}`}
                  onSelect={() => {
                    onChange(variableToValueExpr(variable))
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

function TargetValueEditor({
  value,
  variables,
  disabled,
  onChange,
}: {
  value: ValueExpr
  variables: VisibleVariable[]
  disabled?: boolean
  onChange: (value: ValueExpr) => void
}) {
  const isLiteral = value.kind === 'literal'

  return (
    <div className='flex items-center gap-1.5'>
      <Select
        disabled={disabled}
        onValueChange={(nextMode) => {
          if (nextMode === 'variable') {
            const first = variables[0]
            if (first) onChange(variableToValueExpr(first))
          } else {
            onChange({ kind: 'literal', value: '' })
          }
        }}
        value={isLiteral ? 'literal' : 'variable'}
      >
        <SelectTrigger
          aria-label='目标值类型'
          className='h-8 w-[74px] shrink-0 px-2 text-xs'
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value='literal'>固定值</SelectItem>
          <SelectItem disabled={variables.length === 0} value='variable'>
            变量
          </SelectItem>
        </SelectContent>
      </Select>

      {isLiteral ? (
        <Input
          aria-label='目标固定值'
          className='h-8 min-w-0 flex-1 text-xs'
          disabled={disabled}
          onChange={(event) =>
            onChange({
              kind: 'literal',
              value: parseLiteralInput(event.target.value),
            })
          }
          placeholder='输入对比值'
          value={literalToInput(value.value)}
        />
      ) : (
        <VariableSelectCombobox
          disabled={disabled}
          onChange={onChange}
          placeholder='选择对比变量'
          value={value}
          variables={variables}
        />
      )}
    </div>
  )
}

function VisualRuleEditor({
  rule,
  variables,
  disabled,
  onChange,
}: {
  rule: ConditionRule
  variables: VisibleVariable[]
  disabled?: boolean
  onChange: (rule: ConditionRule) => void
}) {
  const updateCondition = (index: number, next: ConditionOperand) => {
    onChange({
      ...rule,
      conditions: rule.conditions.map((condition, currentIndex) =>
        currentIndex === index ? next : condition
      ),
    })
  }

  const addCondition = () => {
    const firstVariable = variables[0]
    const left: ValueExpr = firstVariable
      ? variableToValueExpr(firstVariable)
      : { kind: 'literal', value: '' }
    onChange({
      ...rule,
      conditions: [
        ...rule.conditions,
        { left, operator: 'eq', right: { kind: 'literal', value: '' } },
      ],
    })
  }

  const removeCondition = (index: number) => {
    if (rule.conditions.length <= 1) return
    onChange({
      ...rule,
      conditions: rule.conditions.filter(
        (_, currentIndex) => currentIndex !== index
      ),
    })
  }

  return (
    <div className='space-y-2' data-testid='visual-condition-editor'>
      {rule.conditions.length > 1 && (
        <div className='flex items-center justify-between gap-2'>
          <span className='text-xs text-muted-foreground'>多条件满足方式</span>
          <ToggleGroup
            disabled={disabled}
            onValueChange={(value) => {
              if (value === 'all' || value === 'any') {
                onChange({ ...rule, combinator: value })
              }
            }}
            size='sm'
            type='single'
            value={rule.combinator}
            variant='outline'
          >
            <ToggleGroupItem className='h-7 px-2 text-xs' value='all'>
              满足全部
            </ToggleGroupItem>
            <ToggleGroupItem className='h-7 px-2 text-xs' value='any'>
              满足任一
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      )}

      {rule.conditions.map((condition, index) => (
        <div
          className='flex flex-col gap-1.5 rounded-md border bg-muted/20 p-2'
          key={index}
        >
          <div className='flex items-center gap-1.5'>
            <span className='shrink-0 text-xs text-muted-foreground'>当</span>
            {condition.left.kind === 'literal' ? (
              <div className='flex min-w-0 flex-1 items-center gap-1'>
                <VariableSelectCombobox
                  disabled={disabled}
                  onChange={(left) =>
                    updateCondition(index, { ...condition, left })
                  }
                  placeholder='选择上游数据'
                  value={condition.left}
                  variables={variables}
                />
              </div>
            ) : (
              <VariableSelectCombobox
                disabled={disabled}
                onChange={(left) =>
                  updateCondition(index, { ...condition, left })
                }
                value={condition.left}
                variables={variables}
              />
            )}
            {rule.conditions.length > 1 && (
              <Button
                aria-label={`删除条件 ${index + 1}`}
                className='size-7 shrink-0 text-muted-foreground hover:text-destructive'
                disabled={disabled}
                onClick={() => removeCondition(index)}
                size='icon'
                type='button'
                variant='ghost'
              >
                <Trash2 className='size-3.5' />
              </Button>
            )}
          </div>

          <div className='flex items-center gap-1.5'>
            <Select
              disabled={disabled}
              onValueChange={(nextOperator) => {
                const operator = nextOperator as ComparisonOperator
                const next: ConditionOperand = {
                  left: condition.left,
                  operator,
                }
                if (!isUnaryOperator(operator)) {
                  next.right = condition.right ?? { kind: 'literal', value: '' }
                }
                updateCondition(index, next)
              }}
              value={condition.operator}
            >
              <SelectTrigger
                aria-label={`条件 ${index + 1} 比较方式`}
                className='h-8 w-[104px] shrink-0 text-xs'
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {OPERATOR_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {!isUnaryOperator(condition.operator) && (
              <div className='min-w-0 flex-1'>
                <TargetValueEditor
                  disabled={disabled}
                  onChange={(right) =>
                    updateCondition(index, { ...condition, right })
                  }
                  value={condition.right ?? { kind: 'literal', value: '' }}
                  variables={variables}
                />
              </div>
            )}
          </div>
        </div>
      ))}

      <Button
        className='h-7 w-fit px-2 text-xs text-muted-foreground'
        disabled={disabled}
        onClick={addCondition}
        size='sm'
        type='button'
        variant='ghost'
      >
        <Plus className='size-3.5' />
        再加一条规则
      </Button>
    </div>
  )
}

interface ConditionBranchesEditorProps {
  branches: ConditionBranchConfig[]
  defaultBranchId?: string
  onChange: (patch: {
    branches?: ConditionBranchConfig[]
    defaultBranchId?: string
  }) => void
  disabled?: boolean
}

export function ConditionBranchesEditor({
  branches,
  defaultBranchId,
  onChange,
  disabled,
}: ConditionBranchesEditorProps) {
  const selectedNodeId = useSelectedNodeId()
  const { canvas, focusNode } = useWorkflowEditorStore()
  const variables = useVisibleVariables(selectedNodeId)

  const getBranchTargetNode = (branchId: string) => {
    if (!selectedNodeId) return null
    const edge = canvas.edges.find(
      (item) =>
        item.source === selectedNodeId && item.sourceHandle === branchId
    )
    if (!edge) return null
    return canvas.nodes.find((node) => node.id === edge.target) ?? null
  }

  const addBranch = () => {
    const ids = new Set(branches.map((branch) => branch.id))
    let index = branches.length + 1
    let id = `branch_${index}`
    while (ids.has(id)) {
      index += 1
      id = `branch_${index}`
    }
    const firstVar = variables[0]
    const baseRule: ConditionRule = {
      combinator: 'all',
      conditions: [
        {
          left: firstVar
            ? variableToValueExpr(firstVar)
            : { kind: 'literal', value: '' },
          operator: 'eq',
          right: { kind: 'literal', value: '' },
        },
      ],
    }

    // 新分支插在默认分支之前，保持默认路径沉底
    const defaultIdx = defaultBranchId
      ? branches.findIndex((b) => b.id === defaultBranchId)
      : -1
    const nextBranch: ConditionBranchConfig = {
      id,
      label: `条件 ${branches.length}`,
      rule: baseRule,
    }
    if (defaultIdx >= 0) {
      const next = [...branches]
      next.splice(defaultIdx, 0, nextBranch)
      onChange({ branches: next })
    } else {
      onChange({ branches: [...branches, nextBranch] })
    }
  }

  const updateBranch = (
    branchId: string,
    patch: Partial<ConditionBranchConfig>
  ) => {
    onChange({
      branches: branches.map((branch) =>
        branch.id === branchId ? { ...branch, ...patch } : branch
      ),
    })
  }

  const removeBranch = (branchId: string) => {
    if (branches.length <= 1) return
    const next = branches.filter((branch) => branch.id !== branchId)
    onChange({
      branches: next,
      ...(defaultBranchId === branchId ? { defaultBranchId: '' } : {}),
    })
  }

  const moveBranch = (index: number, direction: -1 | 1) => {
    const targetIndex = index + direction
    if (targetIndex < 0 || targetIndex >= branches.length) return
    const next = [...branches]
    const [moved] = next.splice(index, 1)
    next.splice(targetIndex, 0, moved)
    onChange({ branches: next })
  }

  // 非默认分支按优先级排在前面，默认路径固定在最后
  const orderedBranches = [
    ...branches.filter((b) => b.id !== defaultBranchId),
    ...branches.filter((b) => b.id === defaultBranchId),
  ]
  const nonDefaultCount = orderedBranches.filter(
    (b) => b.id !== defaultBranchId
  ).length

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex items-center justify-between'>
        <Label className='text-xs font-medium'>判断路径</Label>
        <Button
          disabled={disabled}
          onClick={addBranch}
          size='sm'
          type='button'
          variant='outline'
        >
          <Plus data-icon='inline-start' />
          添加路径
        </Button>
      </div>

      {orderedBranches.map((branch, orderIndex) => {
        const isDefault = defaultBranchId === branch.id
        const targetNode = getBranchTargetNode(branch.id)
        const rawIndex = branches.findIndex((b) => b.id === branch.id)

        return (
          <div
            className={cn(
              'flex flex-col gap-2.5 rounded-md border p-3',
              isDefault && 'border-dashed bg-muted/20'
            )}
            data-testid={`condition-branch-${branch.id}`}
            key={branch.id}
          >
            <div className='flex items-center gap-1.5'>
              <Input
                aria-label='路径名称'
                className='h-8 min-w-0 flex-1 text-xs font-medium'
                disabled={disabled}
                onChange={(event) =>
                  updateBranch(branch.id, { label: event.target.value })
                }
                placeholder='路径名称'
                value={branch.label}
              />

              {!isDefault && nonDefaultCount > 1 && (
                <div className='flex shrink-0 items-center'>
                  <Button
                    aria-label='上移优先级'
                    className='size-7 text-muted-foreground'
                    disabled={disabled || orderIndex === 0}
                    onClick={() => moveBranch(rawIndex, -1)}
                    size='icon'
                    type='button'
                    variant='ghost'
                  >
                    <ArrowUp className='size-3.5' />
                  </Button>
                  <Button
                    aria-label='下移优先级'
                    className='size-7 text-muted-foreground'
                    disabled={disabled || orderIndex >= nonDefaultCount - 1}
                    onClick={() => moveBranch(rawIndex, 1)}
                    size='icon'
                    type='button'
                    variant='ghost'
                  >
                    <ArrowDown className='size-3.5' />
                  </Button>
                </div>
              )}

              <Button
                className='h-7 shrink-0 px-2 text-[11px]'
                disabled={disabled}
                onClick={() =>
                  onChange({
                    defaultBranchId: isDefault ? '' : branch.id,
                  })
                }
                size='sm'
                type='button'
                variant={isDefault ? 'secondary' : 'ghost'}
              >
                {isDefault ? '默认路径' : '设为默认'}
              </Button>

              <Button
                aria-label={`删除路径 ${branch.label}`}
                className='size-7 shrink-0 text-muted-foreground hover:text-destructive'
                disabled={disabled || branches.length <= 1}
                onClick={() => removeBranch(branch.id)}
                size='icon'
                type='button'
                variant='ghost'
              >
                <Trash2 className='size-3.5' />
              </Button>
            </div>

            {isDefault ? (
              <p className='text-xs text-muted-foreground'>
                以上条件均不满足时，自动走此路径。
              </p>
            ) : (
              <VisualRuleEditor
                disabled={disabled}
                onChange={(rule) => updateBranch(branch.id, { rule })}
                rule={branch.rule}
                variables={variables}
              />
            )}

            {/* 实时下游去向 */}
            <div className='flex items-center justify-between border-t pt-2 text-xs'>
              <span className='text-muted-foreground'>连接去向</span>
              {targetNode ? (
                <button
                  className='inline-flex items-center gap-1 font-medium text-foreground hover:underline'
                  onClick={() => focusNode(targetNode.id)}
                  type='button'
                >
                  <ArrowRight className='size-3 text-muted-foreground' />
                  <span className='max-w-40 truncate'>{targetNode.label}</span>
                </button>
              ) : (
                <span className='inline-flex items-center gap-1 text-amber-600 dark:text-amber-400'>
                  <AlertCircle className='size-3' />
                  未连接，请在画布连线
                </span>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}
