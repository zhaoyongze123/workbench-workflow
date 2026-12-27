import { useState } from 'react'
import { validateStartInput, type JsonValue, type SchemaField } from '@workbench-workflow/contracts'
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

/**
 * 开始节点输入表单（由开始节点 inputSchema 生成）：
 * - 内部统一用字符串保存原始输入，便于 Input/Textarea 受控；
 * - 通过纯函数 rawToStartInput 转换为真实 JsonValue 并给出字段级校验错误；
 * - 供编辑器运行弹窗与触发器“触发一次”弹窗复用，避免用户手写 JSON。
 */
export type StartInputRaw = Record<string, string>

export interface StartInputConversion {
  value: Record<string, JsonValue>
  valid: boolean
  errors: Record<string, string>
}

export function initialRawValues(
  schema: SchemaField[],
  initialValues?: Record<string, unknown>
): StartInputRaw {
  const raw: StartInputRaw = {}
  for (const field of schema) {
    const initial = initialValues?.[field.name] ?? field.defaultValue
    if (initial === undefined || initial === null) {
      raw[field.name] = field.type === 'boolean' ? 'false' : ''
      continue
    }
    if (field.type === 'boolean') {
      raw[field.name] = initial === true ? 'true' : 'false'
    } else if (field.type === 'object' || field.type === 'array') {
      raw[field.name] = JSON.stringify(initial, null, 2)
    } else {
      raw[field.name] = String(initial)
    }
  }
  return raw
}

export function rawToStartInput(
  schema: SchemaField[],
  raw: StartInputRaw
): StartInputConversion {
  const value: Record<string, JsonValue> = {}
  const errors: Record<string, string> = {}

  for (const field of schema) {
    const text = raw[field.name] ?? ''
    const label = field.label?.trim() || field.description?.trim() || field.name

    if (field.type === 'boolean') {
      value[field.name] = text === 'true'
      continue
    }

    if (text.trim() === '') {
      if (field.defaultValue !== undefined) {
        value[field.name] = field.defaultValue
      } else if (field.required) {
        errors[field.name] = `请填写${label}`
      }
      continue
    }

    switch (field.type) {
      case 'string':
      case 'datetime':
      case 'file':
        value[field.name] = text
        break
      case 'number': {
        const num = Number(text)
        if (Number.isNaN(num)) {
          errors[field.name] = `${label}需要填写数字`
        } else {
          value[field.name] = num
        }
        break
      }
      case 'object':
      case 'array': {
        try {
          const parsed: unknown = JSON.parse(text)
          if (
            field.type === 'array' &&
            !Array.isArray(parsed)
          ) {
            errors[field.name] = `${label}需要填写 JSON 数组`
          } else if (
            field.type === 'object' &&
            (parsed === null ||
              typeof parsed !== 'object' ||
              Array.isArray(parsed))
          ) {
            errors[field.name] = `${label}需要填写 JSON 对象`
          } else {
            const result = validateStartInput({ [field.name]: parsed }, [field])
            if (result.ok) value[field.name] = result.value[field.name]
            else errors[field.name] = result.message
          }
        } catch {
          errors[field.name] = `${label}不是合法的 JSON`
        }
        break
      }
    }
  }

  return { value, valid: Object.keys(errors).length === 0, errors }
}

/** 从工作流草稿的 business.nodes 中取开始节点输入定义 */
export function getStartSchema(
  business: { nodes: Record<string, unknown> } | null | undefined
): SchemaField[] {
  if (!business) return []
  const node = Object.values(business.nodes).find(
    (config): config is { kind: 'start'; inputSchema: SchemaField[] } =>
      typeof config === 'object' &&
      config !== null &&
      'kind' in config &&
      (config as { kind?: string }).kind === 'start'
  )
  return node?.inputSchema ?? []
}

interface StartInputFieldsProps {
  schema: SchemaField[]
  raw: StartInputRaw
  errors?: Record<string, string>
  onChange: (next: StartInputRaw) => void
  showErrors?: boolean
  disabled?: boolean
  idPrefix?: string
}

/** 受控的开始输入字段表单，使用官方 Field/Input/Textarea/Switch 组合 */
export function StartInputFields({
  schema,
  raw,
  errors = {},
  onChange,
  showErrors = false,
  disabled = false,
  idPrefix = 'start-field',
}: StartInputFieldsProps) {
  const [touched, setTouched] = useState<Record<string, boolean>>({})

  if (schema.length === 0) {
    return (
      <FieldDescription>
        该工作流没有定义开始输入字段，无需填写。
      </FieldDescription>
    )
  }

  const update = (name: string, nextValue: string) => {
    onChange({ ...raw, [name]: nextValue })
  }

  const markTouched = (name: string) => {
    setTouched((prev) => (prev[name] ? prev : { ...prev, [name]: true }))
  }

  return (
    <FieldGroup className='gap-4'>
      {schema.map((field) => {
        const fieldId = `${idPrefix}-${field.name}`
        const error = errors[field.name]
        const showError = Boolean(error) && (showErrors || touched[field.name])
        const text = raw[field.name] ?? ''
        const displayLabel = field.label?.trim() || field.description?.trim() || field.name
        return (
          <Field
            data-disabled={disabled || undefined}
            data-invalid={showError || undefined}
            key={field.name}
          >
            <FieldLabel htmlFor={fieldId}>
              {displayLabel}
              {field.required && (
                <span className='text-destructive' aria-hidden='true'>
                  *
                </span>
              )}
              {displayLabel !== field.name && (
                <span className='text-muted-foreground font-mono text-xs font-normal'>
                  （{field.name}）
                </span>
              )}
            </FieldLabel>
            {field.type === 'boolean' ? (
              <div className='flex items-center gap-2'>
                <Switch
                  checked={text === 'true'}
                  disabled={disabled}
                  id={fieldId}
                  onCheckedChange={(checked) =>
                    update(field.name, checked ? 'true' : 'false')
                  }
                />
                <span className='text-sm text-muted-foreground'>
                  {text === 'true' ? '是' : '否'}
                </span>
              </div>
            ) : field.type === 'object' || field.type === 'array' ? (
              <Textarea
                aria-invalid={showError || undefined}
                className='min-h-24 font-mono text-xs'
                disabled={disabled}
                id={fieldId}
                onBlur={() => markTouched(field.name)}
                onChange={(event) => update(field.name, event.target.value)}
                placeholder={field.type === 'array' ? '[]' : '{}'}
                value={text}
              />
            ) : (
              <Input
                aria-invalid={showError || undefined}
                disabled={disabled}
                id={fieldId}
                onBlur={() => markTouched(field.name)}
                onChange={(event) => update(field.name, event.target.value)}
                placeholder={field.type === 'number' ? '请输入数字' : ''}
                type={
                  field.type === 'number'
                    ? 'number'
                    : field.type === 'datetime'
                      ? 'datetime-local'
                      : 'text'
                }
                value={text}
              />
            )}
            {field.type === 'object' || field.type === 'array' ? (
              <FieldDescription>
                请填写合法的 JSON {field.type === 'array' ? '数组' : '对象'}
              </FieldDescription>
            ) : null}
            {showError && <FieldError>{error}</FieldError>}
          </Field>
        )
      })}
    </FieldGroup>
  )
}
