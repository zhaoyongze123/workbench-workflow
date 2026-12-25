import { Plus, Sparkles, Trash2 } from 'lucide-react'
import { useState } from 'react'
import {
  FIELD_NAME_PATTERN,
  type EndOutputMapping,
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
import { cn } from '@/lib/utils'
import { FieldIdentifierPopover } from '../components/field-identifier-popover'
import { TemplateBadgeInput } from '../components/template-badge-input'
import {
  formatVariableLabel,
  formatVariableType,
} from '../components/variable-picker'
import {
  generateFieldIdentifier,
  shouldAutoSyncIdentifier,
} from '../lib/field-identifier'
import {
  useSelectedNodeId,
  useVisibleVariables,
} from '../store/workflow-editor-store'

interface EndOutputsEditorProps {
  outputs: EndOutputMapping[]
  onChange: (outputs: EndOutputMapping[]) => void
  disabled?: boolean
}

function deriveOutputFieldName(
  variable: VisibleVariable,
  existingNames: Set<string>
): string {
  const rawBase = variable.path[variable.path.length - 1] ?? 'result'
  const sanitized = rawBase.replace(/[^a-zA-Z0-9_]/g, '_')
  const validBase = FIELD_NAME_PATTERN.test(sanitized) ? sanitized : 'result'
  if (!existingNames.has(validBase)) return validBase
  let suffix = 2
  while (existingNames.has(`${validBase}_${suffix}`)) {
    suffix += 1
  }
  return `${validBase}_${suffix}`
}

/** 结束节点最终输出结果映射 */
export function EndOutputsEditor({
  outputs,
  onChange,
  disabled,
}: EndOutputsEditorProps) {
  const selectedNodeId = useSelectedNodeId()
  const variables = useVisibleVariables(selectedNodeId)
  const [importOpen, setImportOpen] = useState(false)

  const nameCounts = new Map<string, number>()
  for (const output of outputs) {
    const trimmed = output.name.trim()
    if (trimmed) {
      nameCounts.set(trimmed, (nameCounts.get(trimmed) ?? 0) + 1)
    }
  }

  const updateOutput = (index: number, patch: Partial<EndOutputMapping>) => {
    onChange(
      outputs.map((output, currentIndex) =>
        currentIndex === index ? { ...output, ...patch } : output
      )
    )
  }

  const addOutput = () => {
    let index = outputs.length + 1
    const names = new Set(outputs.map((output) => output.name))
    let name = `result_${index}`
    while (names.has(name)) {
      index += 1
      name = `result_${index}`
    }
    onChange([...outputs, { label: '', name, value: '' }])
  }

  const importVariable = (variable: VisibleVariable) => {
    const existing = new Set(outputs.map((item) => item.name))
    const name = deriveOutputFieldName(variable, existing)
    const lastPathLabel =
      variable.pathLabels && variable.pathLabels.length > 0
        ? variable.pathLabels[variable.pathLabels.length - 1]
        : undefined
    const label = variable.label || lastPathLabel
    onChange([
      ...outputs,
      { ...(label ? { label } : {}), name, value: variable.token },
    ])
    setImportOpen(false)
  }

  return (
    <div className='flex flex-col gap-2.5'>
      <div className='flex items-center justify-between gap-2'>
        <Label className='text-xs font-medium'>最终输出结果</Label>
        <div className='flex items-center gap-1.5'>
          <Popover onOpenChange={setImportOpen} open={importOpen}>
            <PopoverTrigger asChild>
              <Button
                className='h-7 px-2 text-xs'
                data-testid='end-import-upstream-button'
                disabled={disabled || variables.length === 0}
                size='sm'
                type='button'
                variant='outline'
              >
                <Sparkles className='size-3.5' />
                从上游引入
              </Button>
            </PopoverTrigger>
            <PopoverContent align='end' className='w-72 p-0'>
              <Command>
                <CommandInput
                  className='h-8 text-xs'
                  placeholder='搜索上游输出字段…'
                />
                <CommandList>
                  <CommandEmpty className='py-4 text-center text-xs text-muted-foreground'>
                    无匹配字段
                  </CommandEmpty>
                  <CommandGroup heading='上游可见字段'>
                    {variables.map((variable) => (
                      <CommandItem
                        key={`${variable.source}:${variable.token}`}
                        onSelect={() => importVariable(variable)}
                        value={`${formatVariableLabel(variable)} ${variable.path.join('.')}`}
                      >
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

          <Button
            className='h-7 px-2 text-xs'
            disabled={disabled}
            onClick={addOutput}
            size='sm'
            type='button'
            variant='ghost'
          >
            <Plus className='size-3.5' />
            手动添加
          </Button>
        </div>
      </div>

      {outputs.length === 0 ? (
        <p className='rounded-md border border-dashed px-2.5 py-2 text-xs text-muted-foreground'>
          暂无输出字段
        </p>
      ) : (
        <div className='flex flex-col gap-2'>
          {outputs.map((output, index) => {
            const trimmed = output.name.trim()
            const isDuplicate =
              trimmed.length > 0 && (nameCounts.get(trimmed) ?? 0) > 1
            const isInvalid =
              trimmed.length > 0 && !FIELD_NAME_PATTERN.test(trimmed)
            const nameError = isDuplicate
              ? `输出字段标识「${trimmed}」重复`
              : isInvalid
                ? '字段标识仅支持字母开头，包含字母、数字或下划线'
                : !trimmed
                  ? '请填写输出字段标识'
                  : null
            const displayLabel = output.label ?? output.name
            const siblingNames = outputs
              .filter((_, i) => i !== index)
              .map((item) => item.name)

            return (
              <div
                className='flex flex-col gap-1.5 rounded-md border p-2.5'
                key={`end-output-${index}`}
              >
                <div className='flex items-center gap-1.5'>
                  <Input
                    aria-label='输出业务名称'
                    className={cn(
                      'h-8 min-w-0 flex-1 text-xs',
                      (isDuplicate || isInvalid) &&
                        'border-destructive focus-visible:ring-destructive'
                    )}
                    disabled={disabled}
                    onChange={(event) => {
                      const nextLabel = event.target.value
                      const patch: Partial<EndOutputMapping> = {
                        label: nextLabel,
                      }
                      if (
                        shouldAutoSyncIdentifier({
                          currentName: output.name,
                          prevLabel: output.label,
                          fallbackPrefix: 'result',
                        })
                      ) {
                        patch.name = generateFieldIdentifier(
                          nextLabel,
                          siblingNames,
                          'result'
                        )
                      }
                      updateOutput(index, patch)
                    }}
                    placeholder='输出名称（如 最终报告）'
                    value={displayLabel}
                  />
                  <FieldIdentifierPopover
                    canRegenerate={Boolean(displayLabel.trim())}
                    disabled={disabled}
                    error={nameError}
                    name={output.name}
                    onNameChange={(nextName) =>
                      updateOutput(index, { name: nextName })
                    }
                    onRegenerate={() =>
                      updateOutput(index, {
                        name: generateFieldIdentifier(
                          displayLabel,
                          siblingNames,
                          'result'
                        ),
                      })
                    }
                    triggerLabel={`设置输出 ${displayLabel || index + 1} 标识`}
                  />
                  <Button
                    aria-label={`删除输出 ${displayLabel || index + 1}`}
                    className='size-7 shrink-0 text-muted-foreground hover:text-destructive'
                    disabled={disabled}
                    onClick={() =>
                      onChange(
                        outputs.filter(
                          (_, currentIndex) => currentIndex !== index
                        )
                      )
                    }
                    size='icon'
                    type='button'
                    variant='ghost'
                  >
                    <Trash2 className='size-3.5' />
                  </Button>
                </div>
                <TemplateBadgeInput
                  disabled={disabled}
                  onChange={(value) => updateOutput(index, { value })}
                  placeholder='输入 @ 选择上游输出值'
                  value={
                    typeof output.value === 'string'
                      ? output.value
                      : JSON.stringify(output.value)
                  }
                />
                {isDuplicate ? (
                  <p className='text-[11px] text-destructive'>
                    输出字段名「{trimmed}」重复
                  </p>
                ) : isInvalid ? (
                  <p className='text-[11px] text-destructive'>
                    字段名仅支持字母开头，包含字母、数字或下划线
                  </p>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
