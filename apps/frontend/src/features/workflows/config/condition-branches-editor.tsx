import { Plus, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { EditorProps } from '@monaco-editor/react'
import {
  conditionRuleSchema,
  type ConditionBranchConfig,
} from '@workbench-workflow/contracts'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CodeEditor } from '@/components/ui/code-editor'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'

// 条件规则 JSON 编辑：关闭 minimap，保持固定高度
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
  disabled,
  onRuleChange,
}: {
  branch: ConditionBranchConfig
  disabled?: boolean
  onRuleChange: (rule: ConditionBranchConfig['rule']) => void
}) {
  const [text, setText] = useState(() => JSON.stringify(branch.rule, null, 2))
  const [error, setError] = useState<string | null>(null)
  const serialized = JSON.stringify(branch.rule, null, 2)

  useEffect(() => {
    // 外部规则变化时重置本地编辑文本与错误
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
    <div className='space-y-1'>
      <Label className='text-muted-foreground text-xs'>
        规则（结构化 ConditionRule，发布时编译为 SWITCH evaluator）
      </Label>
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
  )
}

export function ConditionBranchesEditor({
  branches,
  defaultBranchId,
  onChange,
  disabled,
}: ConditionBranchesEditorProps) {
  const addBranch = () => {
    const ids = new Set(branches.map((branch) => branch.id))
    let index = branches.length + 1
    let id = `branch_${index}`
    while (ids.has(id)) {
      index += 1
      id = `branch_${index}`
    }
    const baseRule = branches[0]?.rule ?? {
      combinator: 'all' as const,
      conditions: [
        {
          left: { kind: 'workflowInput' as const, path: [] },
          operator: 'isNotEmpty' as const,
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
            />
          </div>
        )
      })}
    </div>
  )
}
