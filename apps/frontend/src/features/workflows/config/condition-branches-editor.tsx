import {
  ChevronDown,
  ChevronRight,
  Plus,
  Trash2,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { EditorProps } from '@monaco-editor/react'
import {
  compileStructuredRef,
  conditionRuleSchema,
  type ConditionBranchConfig,
  type ConditionOperand,
  type ConditionRule,
  type ComparisonOperator,
  type JsonValue,
  type ValueExpr,
  type VisibleVariable,
} from '@workbench-workflow/contracts'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CodeEditor } from '@/components/ui/code-editor'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { formatVariableLabel, formatVariableType } from '../components/variable-picker'
import {
  useSelectedNodeId,
  useVisibleVariables,
} from '../store/workflow-editor-store'

// 条件规则 JSON 高级模式：关闭 minimap，保持固定高度
const RULE_EDITOR_OPTIONS: EditorProps['options'] = {
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  fontSize: 12,
  lineNumbers: 'on',
  folding: false,
  wordWrap: 'on',
  tabSize: 2,
  padding: { top: 8, bottom: 8 },
  automaticLayout: true,
}
const DISABLED_RULE_EDITOR_OPTIONS: EditorProps['options'] = {
  ...RULE_EDITOR_OPTIONS,
  readOnly: true,
}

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

/** 固定值输入：能按 JSON 解析的数字/布尔/对象按原类型保存，其余按文本保存 */
function parseLiteralInput(text: string): JsonValue {
  const trimmed = text.trim()
  if (trimmed === '') return ''
  try {
    return JSON.parse(trimmed) as JsonValue
  } catch {
    return text
  }
}

function OperandEditor({
  label,
  value,
  variables,
  disabled,
  onChange,
}: {
  label: string
  value: ValueExpr
  variables: VisibleVariable[]
  disabled?: boolean
  onChange: (value: ValueExpr) => void
}) {
  const isLiteral = value.kind === 'literal'
  const refToken = isLiteral ? '' : compileStructuredRef(value)
  const matchedVariable = variables.find(
    (variable) => variable.token === refToken
  )

  return (
    <div className='flex min-w-0 flex-1 flex-col gap-1'>
      <span className='text-muted-foreground text-[11px]'>{label}</span>
      <div className='flex gap-1.5'>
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
            aria-label={`${label}类型`}
            className='h-8 w-[78px] shrink-0 text-xs'
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem disabled={variables.length === 0} value='variable'>
              变量
            </SelectItem>
            <SelectItem value='literal'>固定值</SelectItem>
          </SelectContent>
        </Select>

        {isLiteral ? (
          <Input
            aria-label={`${label}固定值`}
            className='h-8 text-xs'
            disabled={disabled}
            onChange={(event) =>
              onChange({
                kind: 'literal',
                value: parseLiteralInput(event.target.value),
              })
            }
            placeholder='固定值'
            value={literalToInput(value.value)}
          />
        ) : (
          <Select
            disabled={disabled}
            onValueChange={(token) => {
              const variable = variables.find((item) => item.token === token)
              if (variable) onChange(variableToValueExpr(variable))
            }}
            value={matchedVariable ? refToken : ''}
          >
            <SelectTrigger
              aria-label={`${label}变量`}
              className='h-8 min-w-0 flex-1 text-xs'
            >
              <SelectValue placeholder='选择变量' />
            </SelectTrigger>
            <SelectContent>
              {variables.map((variable) => (
                <SelectItem
                  key={`${variable.source}:${variable.token}`}
                  value={variable.token}
                >
                  {formatVariableLabel(variable)}（
                  {formatVariableType(variable)}）
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
      {!isLiteral && !matchedVariable && refToken ? (
        <span className='text-destructive text-[11px]'>
          当前引用的变量不可见，请重新选择
        </span>
      ) : null}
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
      <div className='flex items-center gap-2'>
        <span className='text-muted-foreground text-xs'>条件关系</span>
        <Select
          disabled={disabled}
          onValueChange={(value) =>
            onChange({ ...rule, combinator: value as ConditionRule['combinator'] })
          }
          value={rule.combinator}
        >
          <SelectTrigger
            aria-label='条件关系'
            className='h-8 flex-1 text-xs'
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>满足全部条件（AND）</SelectItem>
            <SelectItem value='any'>满足任一条件（OR）</SelectItem>
          </SelectContent>
        </Select>
        <Button
          disabled={disabled}
          onClick={addCondition}
          size='sm'
          type='button'
          variant='outline'
        >
          <Plus className='size-3.5' />
          条件
        </Button>
      </div>

      {rule.conditions.map((condition, index) => (
        <div
          className='bg-muted/30 flex flex-col gap-2 rounded-md border p-2'
          key={index}
        >
          <div className='flex items-center justify-between'>
            <span className='text-muted-foreground text-[11px] font-medium'>
              条件 {index + 1}
            </span>
            <Button
              aria-label={`删除条件 ${index + 1}`}
              disabled={disabled || rule.conditions.length <= 1}
              onClick={() => removeCondition(index)}
              size='icon'
              type='button'
              variant='ghost'
            >
              <Trash2 className='size-3.5' />
            </Button>
          </div>

          <OperandEditor
            disabled={disabled}
            label='左值'
            onChange={(left) => updateCondition(index, { ...condition, left })}
            value={condition.left}
            variables={variables}
          />

          <div className='flex flex-col gap-1'>
            <span className='text-muted-foreground text-[11px]'>比较符</span>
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
                aria-label={`条件 ${index + 1} 比较符`}
                className='h-8 w-full text-xs'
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
          </div>

          {!isUnaryOperator(condition.operator) ? (
            <OperandEditor
              disabled={disabled}
              label='右值'
              onChange={(right) =>
                updateCondition(index, { ...condition, right })
              }
              value={condition.right ?? { kind: 'literal', value: '' }}
              variables={variables}
            />
          ) : null}
        </div>
      ))}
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

function BranchRuleEditor({
  branch,
  variables,
  disabled,
  onRuleChange,
}: {
  branch: ConditionBranchConfig
  variables: VisibleVariable[]
  disabled?: boolean
  onRuleChange: (rule: ConditionBranchConfig['rule']) => void
}) {
  const [advanced, setAdvanced] = useState(false)
  const [text, setText] = useState(() => JSON.stringify(branch.rule, null, 2))
  const [error, setError] = useState<string | null>(null)
  const serialized = JSON.stringify(branch.rule, null, 2)

  useEffect(() => {
    // 规则从可视化模式变化时同步高级模式文本
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setText(serialized)
    setError(null)
  }, [serialized])

  // Monaco 的 blur 监听只在挂载时绑定，通过 ref 读取最新文本与回调
  const textRef = useRef(text)
  const onRuleChangeRef = useRef(onRuleChange)

  useEffect(() => {
    textRef.current = text
  }, [text])

  useEffect(() => {
    onRuleChangeRef.current = onRuleChange
  }, [onRuleChange])

  const validate = useCallback(() => {
    try {
      const parsed = JSON.parse(textRef.current) as unknown
      const result = conditionRuleSchema.safeParse(parsed)
      if (!result.success) {
        setError(
          result.error.issues
            .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
            .join('；')
        )
        return
      }
      setError(null)
      onRuleChangeRef.current(result.data)
    } catch (err) {
      setError(
        `JSON 解析失败：${err instanceof Error ? err.message : String(err)}`
      )
    }
  }, [])

  return (
    <div className='space-y-2'>
      <div className='flex items-center justify-between'>
        <Label className='text-muted-foreground text-xs'>规则</Label>
        <Button
          className='text-muted-foreground h-6 px-2 text-[11px]'
          onClick={() => setAdvanced((current) => !current)}
          size='sm'
          type='button'
          variant='ghost'
        >
          {advanced ? (
            <ChevronDown className='size-3.5' />
          ) : (
            <ChevronRight className='size-3.5' />
          )}
          高级 JSON
        </Button>
      </div>

      {advanced ? (
        <div className='space-y-1'>
          <div className='overflow-hidden rounded-md border'>
            <CodeEditor
              height='180px'
              language='json'
              onChange={(value) => setText(value ?? '')}
              onMount={(editor) => {
                editor.onDidBlurEditorText(() => validate())
              }}
              options={
                disabled ? DISABLED_RULE_EDITOR_OPTIONS : RULE_EDITOR_OPTIONS
              }
              value={text}
            />
          </div>
          {error && <p className='text-destructive text-xs'>{error}</p>}
        </div>
      ) : (
        <VisualRuleEditor
          disabled={disabled}
          onChange={onRuleChange}
          rule={branch.rule}
          variables={variables}
        />
      )}
    </div>
  )
}

export function ConditionBranchesEditor({
  branches,
  defaultBranchId,
  onChange,
  disabled,
}: ConditionBranchesEditorProps) {
  const selectedNodeId = useSelectedNodeId()
  const variables = useVisibleVariables(selectedNodeId)

  const addBranch = () => {
    const ids = new Set(branches.map((branch) => branch.id))
    let index = branches.length + 1
    let id = `branch_${index}`
    while (ids.has(id)) {
      index += 1
      id = `branch_${index}`
    }
    const baseRule: ConditionRule = branches[0]?.rule ?? {
      combinator: 'all',
      conditions: [
        {
          left: { kind: 'workflowInput', path: [] },
          operator: 'isNotEmpty',
        },
      ],
    }
    onChange({
      branches: [
        ...branches,
        { id, label: `分支 ${index}`, rule: baseRule },
      ],
    })
  }

  const updateBranch = (index: number, patch: Partial<ConditionBranchConfig>) => {
    onChange({
      branches: branches.map((branch, currentIndex) =>
        currentIndex === index ? { ...branch, ...patch } : branch
      ),
    })
  }

  const removeBranch = (index: number) => {
    const removed = branches[index]
    const next = branches.filter((_, currentIndex) => currentIndex !== index)
    onChange({
      branches: next,
      ...(removed && defaultBranchId === removed.id
        ? { defaultBranchId: '' }
        : {}),
    })
  }

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex items-center justify-between'>
        <Label>条件分支（decisionCases / defaultCase）</Label>
        <Button
          disabled={disabled}
          onClick={addBranch}
          size='sm'
          type='button'
          variant='outline'
        >
          <Plus className='size-4' />
          添加分支
        </Button>
      </div>
      {branches.map((branch, index) => {
        const isDefault = defaultBranchId === branch.id
        return (
          <div
            className={cn(
              'flex flex-col gap-2 rounded-md border p-3',
              isDefault && 'border-primary/50'
            )}
            key={branch.id}
          >
            <div className='flex items-center gap-2'>
              <Input
                disabled={disabled}
                onChange={(event) =>
                  updateBranch(index, { label: event.target.value })
                }
                placeholder='分支名称'
                value={branch.label}
              />
              <Badge variant='outline'>{branch.id}</Badge>
              <Button
                disabled={disabled}
                onClick={() =>
                  onChange({
                    defaultBranchId: isDefault ? '' : branch.id,
                  })
                }
                size='sm'
                type='button'
                variant={isDefault ? 'default' : 'outline'}
              >
                {isDefault ? '默认分支' : '设为默认'}
              </Button>
              <Button
                disabled={disabled}
                onClick={() => removeBranch(index)}
                size='icon'
                type='button'
                variant='ghost'
              >
                <Trash2 className='size-4' />
              </Button>
            </div>
            <BranchRuleEditor
              branch={branch}
              disabled={disabled}
              onRuleChange={(rule) => updateBranch(index, { rule })}
              variables={variables}
            />
          </div>
        )
      })}
    </div>
  )
}
