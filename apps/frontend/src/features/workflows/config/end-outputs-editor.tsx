import { Plus, Trash2 } from 'lucide-react'
import type { EndOutputMapping } from '@workbench-workflow/contracts'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { TemplateBadgeInput } from '../components/template-badge-input'

interface EndOutputsEditorProps {
  outputs: EndOutputMapping[]
  onChange: (outputs: EndOutputMapping[]) => void
  disabled?: boolean
}

/** End 最终输出映射，发布时编译为 Conductor outputParameters */
export function EndOutputsEditor({
  outputs,
  onChange,
  disabled,
}: EndOutputsEditorProps) {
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
    let name = `output_${index}`
    while (names.has(name)) {
      index += 1
      name = `output_${index}`
    }
    onChange([...outputs, { name, value: '' }])
  }

  return (
    <div className='flex flex-col gap-2'>
      <div className='flex items-center justify-between'>
        <Label>最终输出映射（outputParameters）</Label>
        <Button
          disabled={disabled}
          onClick={addOutput}
          size='sm'
          type='button'
          variant='outline'
        >
          <Plus className='size-4' />
          添加输出
        </Button>
      </div>
      {outputs.length === 0 ? (
        <p className='text-muted-foreground text-xs'>
          尚未配置最终输出；正式运行后不会返回顶层结果字段
        </p>
      ) : (
        <div className='flex flex-col gap-2'>
          {outputs.map((output, index) => (
            <div
              className='flex flex-col gap-2 rounded-md border p-2'
              key={`end-output-${index}`}
            >
              <div className='flex items-center gap-2'>
                <Input
                  disabled={disabled}
                  onChange={(event) =>
                    updateOutput(index, { name: event.target.value })
                  }
                  placeholder='输出字段名'
                  value={output.name}
                />
                <Button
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
                  <Trash2 className='size-4' />
                </Button>
              </div>
              <TemplateBadgeInput
                disabled={disabled}
                onChange={(value) => updateOutput(index, { value })}
                placeholder='@ 引用上游可见变量'
                value={
                  typeof output.value === 'string'
                    ? output.value
                    : JSON.stringify(output.value)
                }
              />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
