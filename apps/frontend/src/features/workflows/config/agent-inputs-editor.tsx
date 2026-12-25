import { Plus, Trash2 } from 'lucide-react'
import type { JsonValue } from '@workbench-workflow/contracts'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { TemplateBadgeInput } from '../components/template-badge-input'

interface AgentInputsEditorProps {
  inputs: Record<string, JsonValue>
  onChange: (inputs: Record<string, JsonValue>) => void
  disabled?: boolean
  title?: string
}

/** Agent 显式输入映射：key 为原生 inputParameters 字段名，value 支持 ${...} 变量表达式 */
export function AgentInputsEditor({
  inputs,
  onChange,
  disabled,
  title = '指定输入',
}: AgentInputsEditorProps) {
  const entries = Object.entries(inputs)

  const renameInputKey = (oldKey: string, newKey: string) => {
    if (!newKey || newKey === oldKey) return
    if (newKey in inputs) return
    const next: Record<string, JsonValue> = {}
    for (const [key, value] of Object.entries(inputs)) {
      next[key === oldKey ? newKey : key] = value
    }
    onChange(next)
  }

  const addInput = () => {
    let index = entries.length + 1
    let key = `input_${index}`
    while (key in inputs) {
      index += 1
      key = `input_${index}`
    }
    onChange({ ...inputs, [key]: '' })
  }

  const removeInput = (key: string) => {
    const next = { ...inputs }
    delete next[key]
    onChange(next)
  }

  return (
    <div className='flex flex-col gap-2'>
      <div className='flex items-center justify-between'>
        <Label className='text-xs font-medium'>{title}</Label>
        <Button
          className='h-7 px-2 text-xs'
          disabled={disabled}
          onClick={addInput}
          size='sm'
          type='button'
          variant='outline'
        >
          <Plus className='size-3.5' />
          添加输入
        </Button>
      </div>
      {entries.length === 0 ? (
        <p className='text-muted-foreground text-xs'>暂无显式输入映射</p>
      ) : (
        <div className='flex flex-col gap-2'>
          {entries.map(([key, value]) => (
            <div className='flex flex-col gap-2 rounded-md border p-2' key={key}>
              <div className='flex items-center gap-2'>
                <Input
                  disabled={disabled}
                  onChange={(event) => renameInputKey(key, event.target.value)}
                  value={key}
                />
                <Button
                  disabled={disabled}
                  onClick={() => removeInput(key)}
                  size='icon'
                  type='button'
                  variant='ghost'
                >
                  <Trash2 className='size-4' />
                </Button>
              </div>
              <TemplateBadgeInput
                disabled={disabled}
                onChange={(nextValue) =>
                  onChange({ ...inputs, [key]: nextValue })
                }
                placeholder='输入值或 @ 引用可见变量'
                value={
                  typeof value === 'string' ? value : JSON.stringify(value)
                }
              />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
