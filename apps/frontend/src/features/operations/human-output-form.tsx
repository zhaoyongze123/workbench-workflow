import { useState } from 'react'
import type { SchemaField } from '@workbench-workflow/contracts'
import { Badge } from '@/components/ui/badge'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'

type HumanOutputFormProps = {
  schema: SchemaField[]
  value: Record<string, unknown>
  onChange: (value: Record<string, unknown>, valid: boolean) => void
}

/**
 * 根据 Human 节点 outputSchema 生成表单：
 * 标量字段使用官方 Input/Switch，复杂字段使用 JSON 文本编辑；无 schema 时退化为整个输出 JSON 编辑。
 * 组件由父级通过 key 重置，保证切换任务时表单状态独立。
 */
export function HumanOutputForm({
  schema,
  value,
  onChange,
}: HumanOutputFormProps) {
  const [complexRaw, setComplexRaw] = useState<Record<string, string>>({})
  const [complexErrors, setComplexErrors] = useState<Record<string, string>>({})
  const [rawJson, setRawJson] = useState(() => JSON.stringify(value, null, 2))
  const [rawError, setRawError] = useState<string | null>(null)

  const emit = (
    nextValue: Record<string, unknown>,
    nextErrors: Record<string, string>
  ) => {
    onChange(nextValue, Object.keys(nextErrors).length === 0)
  }

  if (schema.length === 0) {
    return (
      <Field data-invalid={rawError !== null || undefined}>
        <FieldLabel htmlFor='human-json-output'>输出 JSON 对象</FieldLabel>
        <Textarea
          aria-invalid={rawError !== null || undefined}
          className='min-h-32 font-mono text-xs'
          data-testid='human-task-output'
          id='human-json-output'
          onChange={(event) => {
            const text = event.target.value
            setRawJson(text)
            try {
              const parsed: unknown = JSON.parse(text)
              if (
                parsed === null ||
                typeof parsed !== 'object' ||
                Array.isArray(parsed)
              ) {
                setRawError('输出内容需要是 JSON 对象，例如 {"approved": true}')
                onChange(value, false)
                return
              }
              setRawError(null)
              onChange(parsed as Record<string, unknown>, true)
            } catch (error) {
              setRawError(
                `输出内容不是合法的 JSON：${error instanceof Error ? error.message : String(error)}`
              )
              onChange(value, false)
            }
          }}
          placeholder='{"approved": true}'
          value={rawJson}
        />
        <FieldDescription>
          该步骤未定义输出字段，请填写一个 JSON 对象作为结果，例如 {'{"approved": true}'}。
        </FieldDescription>
        {rawError && <FieldError>{rawError}</FieldError>}
      </Field>
    )
  }

  const updateScalar = (name: string, next: unknown) => {
    const nextValue = { ...value }
    if (next === undefined) delete nextValue[name]
    else nextValue[name] = next
    emit(nextValue, complexErrors)
  }

  const updateComplex = (field: SchemaField, text: string) => {
    setComplexRaw((prev) => ({ ...prev, [field.name]: text }))
    try {
      const parsed: unknown = JSON.parse(text)
      if (field.type === 'array' && !Array.isArray(parsed)) {
        throw new Error('需要 JSON 数组')
      }
      if (
        field.type === 'object' &&
        (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
      ) {
        throw new Error('需要 JSON 对象')
      }
      const nextErrors = { ...complexErrors }
      delete nextErrors[field.name]
      setComplexErrors(nextErrors)
      emit({ ...value, [field.name]: parsed }, nextErrors)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const nextErrors = { ...complexErrors, [field.name]: message }
      setComplexErrors(nextErrors)
      emit(value, nextErrors)
    }
  }

  return (
    <FieldGroup className='gap-4'>
      {schema.map((field) => {
        const fieldId = `human-field-${field.name}`
        const current = value[field.name]
        const complexError = complexErrors[field.name]
        return (
          <Field data-invalid={complexError !== undefined || undefined} key={field.name}>
            <div className='flex items-center gap-2'>
              <FieldLabel htmlFor={fieldId}>
                {field.name}
                {field.required && (
                  <span className='text-destructive'>*</span>
                )}
              </FieldLabel>
              <Badge variant='outline'>{field.type}</Badge>
            </div>
            {field.description && (
              <FieldDescription>{field.description}</FieldDescription>
            )}
            {field.type === 'string' && (
              <Input
                data-testid={`human-field-${field.name}`}
                id={fieldId}
                onChange={(event) => updateScalar(field.name, event.target.value)}
                value={typeof current === 'string' ? current : ''}
              />
            )}
            {field.type === 'number' && (
              <Input
                data-testid={`human-field-${field.name}`}
                id={fieldId}
                onChange={(event) => {
                  const raw = event.target.value
                  if (raw === '') {
                    updateScalar(field.name, undefined)
                  } else {
                    const num = Number(raw)
                    updateScalar(field.name, Number.isNaN(num) ? undefined : num)
                  }
                }}
                type='number'
                value={
                  typeof current === 'number' && !Number.isNaN(current)
                    ? String(current)
                    : ''
                }
              />
            )}
            {field.type === 'boolean' && (
              <Field orientation='horizontal'>
                <Switch
                  checked={current === true}
                  data-testid={`human-field-${field.name}`}
                  id={fieldId}
                  onCheckedChange={(checked) =>
                    updateScalar(field.name, checked)
                  }
                />
                <FieldLabel htmlFor={fieldId}>
                  {current === true ? '是' : '否'}
                </FieldLabel>
              </Field>
            )}
            {field.type === 'datetime' && (
              <Input
                data-testid={`human-field-${field.name}`}
                id={fieldId}
                onChange={(event) => updateScalar(field.name, event.target.value)}
                type='datetime-local'
                value={typeof current === 'string' ? current : ''}
              />
            )}
            {field.type === 'file' && (
              <Input
                data-testid={`human-field-${field.name}`}
                id={fieldId}
                onChange={(event) => updateScalar(field.name, event.target.value)}
                placeholder='文件路径或 URL'
                value={typeof current === 'string' ? current : ''}
              />
            )}
            {(field.type === 'object' || field.type === 'array') && (
              <>
                <Textarea
                  aria-invalid={complexError !== undefined || undefined}
                  className='min-h-20 font-mono text-xs'
                  data-testid={`human-field-${field.name}`}
                  id={fieldId}
                  onChange={(event) =>
                    updateComplex(field, event.target.value)
                  }
                  value={
                    complexRaw[field.name] ??
                    JSON.stringify(
                      current ?? (field.type === 'array' ? [] : {}),
                      null,
                      2
                    )
                  }
                />
                {complexError && <FieldError>{complexError}</FieldError>}
              </>
            )}
          </Field>
        )
      })}
    </FieldGroup>
  )
}
