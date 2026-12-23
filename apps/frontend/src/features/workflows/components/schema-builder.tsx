/**
 * Adapted from vercel-labs/workflow-builder-template
 * components/workflow/config/schema-builder.tsx (Apache-2.0).
 * Copyright 2025 Vercel, Inc.
 *
 * 本地改动：移除 nanoid 依赖，类型引用本地 SchemaField；中文化标签，
 * 并补齐必填开关与默认值配置，满足业务用户可视化配置输入/输出契约。
 */
import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type {
  JsonValue,
  SchemaField,
  SchemaFieldType,
} from '@workbench-workflow/contracts'

type SchemaBuilderProps = {
  schema: SchemaField[]
  onChange: (schema: SchemaField[]) => void
  disabled?: boolean
  level?: number
}

const FIELD_TYPE_OPTIONS: Array<{ value: SchemaFieldType; label: string }> = [
  { value: 'string', label: '文本' },
  { value: 'number', label: '数字' },
  { value: 'boolean', label: '布尔' },
  { value: 'object', label: '对象' },
  { value: 'array', label: '数组' },
  { value: 'datetime', label: '日期时间' },
  { value: 'file', label: '文件' },
]

const ITEM_TYPE_OPTIONS: Array<{
  value: NonNullable<SchemaField['itemType']>
  label: string
}> = [
  { value: 'string', label: '文本' },
  { value: 'number', label: '数字' },
  { value: 'boolean', label: '布尔' },
  { value: 'object', label: '对象' },
]

function defaultValueToInput(field: SchemaField): string {
  if (field.defaultValue === undefined) return ''
  if (typeof field.defaultValue === 'string') return field.defaultValue
  return JSON.stringify(field.defaultValue) ?? ''
}

/** 默认值按字段类型解析：文本保持原文，数字/布尔/对象/数组尝试按 JSON 值保存 */
function parseDefaultValue(
  raw: string,
  type: SchemaFieldType
): JsonValue | undefined {
  if (raw.trim() === '') return undefined
  if (type === 'number') {
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : raw
  }
  if (type === 'boolean') {
    if (raw.trim() === 'true') return true
    if (raw.trim() === 'false') return false
    return raw
  }
  if (type === 'object' || type === 'array') {
    try {
      return JSON.parse(raw) as JsonValue
    } catch {
      return raw
    }
  }
  return raw
}

export function SchemaBuilder({
  schema,
  onChange,
  disabled,
  level = 0,
}: SchemaBuilderProps) {
  const addField = () => {
    onChange([...schema, { id: crypto.randomUUID(), name: '', type: 'string' }])
  }

  const resetDependentFields = (
    field: SchemaField,
    type: SchemaField['type']
  ): SchemaField => {
    const updated = { ...field }

    if (type !== 'array') {
      updated.itemType = undefined
    }
    if (type !== 'object') {
      updated.fields = undefined
    }
    if (type === 'array' && !updated.itemType) {
      updated.itemType = 'string'
    }
    if (type === 'object' && !updated.fields) {
      updated.fields = []
    }

    return updated
  }

  const updateField = (index: number, updates: Partial<SchemaField>) => {
    const newSchema = [...schema]
    newSchema[index] = { ...newSchema[index], ...updates }

    if (updates.type) {
      newSchema[index] = resetDependentFields(newSchema[index], updates.type)
    }

    onChange(newSchema)
  }

  const removeField = (index: number) => {
    onChange(schema.filter((_, i) => i !== index))
  }

  const updateNestedFields = (index: number, fields: SchemaField[]) => {
    const newSchema = [...schema]
    newSchema[index] = { ...newSchema[index], fields }
    onChange(newSchema)
  }

  const indentClass = level > 0 ? 'ml-4 border-l-2 border-muted pl-4' : ''

  return (
    <div className={`flex flex-col gap-3 ${indentClass}`}>
      {schema.map((field, index) => {
        const fieldId = field.id || `field-${level}-${index}`
        return (
          <div className='flex flex-col gap-2 rounded-md border p-3' key={fieldId}>
            <div className='flex gap-2'>
              <div className='flex flex-1 flex-col gap-2'>
                <Label
                  className='ml-1'
                  htmlFor={`field-name-${level}-${index}`}
                >
                  属性名
                </Label>
                <Input
                  disabled={disabled}
                  id={`field-name-${level}-${index}`}
                  onChange={(e) => updateField(index, { name: e.target.value })}
                  placeholder='例如 topic'
                  value={field.name}
                />
              </div>
              <div className='flex flex-1 flex-col gap-2'>
                <Label
                  className='ml-1'
                  htmlFor={`field-type-${level}-${index}`}
                >
                  类型
                </Label>
                <Select
                  disabled={disabled}
                  onValueChange={(value) =>
                    updateField(index, {
                      type: value as SchemaField['type'],
                    })
                  }
                  value={field.type}
                >
                  <SelectTrigger
                    className='w-full'
                    id={`field-type-${level}-${index}`}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {FIELD_TYPE_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className='flex items-end'>
                <Button
                  aria-label='删除字段'
                  disabled={disabled}
                  onClick={() => removeField(index)}
                  size='icon'
                  type='button'
                  variant='ghost'
                >
                  <Trash2 className='size-4' />
                </Button>
              </div>
            </div>

            <div className='flex items-end gap-2'>
              <div className='flex flex-1 flex-col gap-2'>
                <Label
                  className='ml-1'
                  htmlFor={`field-default-${level}-${index}`}
                >
                  默认值（可选）
                </Label>
                <Input
                  disabled={disabled}
                  id={`field-default-${level}-${index}`}
                  onChange={(e) =>
                    updateField(index, {
                      defaultValue: parseDefaultValue(e.target.value, field.type),
                    })
                  }
                  placeholder='运行未传入时使用的值'
                  value={defaultValueToInput(field)}
                />
              </div>
              <label className='mb-1 flex h-9 cursor-pointer items-center gap-2 text-xs'>
                <Checkbox
                  checked={Boolean(field.required)}
                  disabled={disabled}
                  id={`field-required-${level}-${index}`}
                  onCheckedChange={(checked) =>
                    updateField(index, { required: checked === true })
                  }
                />
                必填
              </label>
            </div>

            {field.type === 'array' && (
              <div className='flex flex-col gap-2'>
                <Label
                  className='ml-1'
                  htmlFor={`field-item-type-${level}-${index}`}
                >
                  数组元素类型
                </Label>
                <Select
                  disabled={disabled}
                  onValueChange={(value) =>
                    updateField(index, {
                      itemType: value as SchemaField['itemType'],
                    })
                  }
                  value={field.itemType || 'string'}
                >
                  <SelectTrigger
                    className='w-full'
                    id={`field-item-type-${level}-${index}`}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ITEM_TYPE_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {field.type === 'object' && (
              <div className='mt-2'>
                <Label className='mb-2 block'>对象子字段</Label>
                <SchemaBuilder
                  disabled={disabled}
                  level={level + 1}
                  onChange={(fields) => updateNestedFields(index, fields)}
                  schema={field.fields || []}
                />
              </div>
            )}

            {field.type === 'array' && field.itemType === 'object' && (
              <div className='mt-2'>
                <Label className='mb-2 block'>数组元素子字段</Label>
                <SchemaBuilder
                  disabled={disabled}
                  level={level + 1}
                  onChange={(fields) => updateNestedFields(index, fields)}
                  schema={field.fields || []}
                />
              </div>
            )}

            <div className='flex flex-col gap-2'>
              <Label className='ml-1' htmlFor={`field-desc-${level}-${index}`}>
                说明（可选）
              </Label>
              <Input
                disabled={disabled}
                id={`field-desc-${level}-${index}`}
                onChange={(e) =>
                  updateField(index, { description: e.target.value })
                }
                placeholder='说明该字段用途'
                value={field.description || ''}
              />
            </div>
          </div>
        )
      })}

      <Button
        className='w-full'
        disabled={disabled}
        onClick={addField}
        type='button'
        variant='outline'
      >
        <Plus className='size-4' />
        添加字段
      </Button>
    </div>
  )
}
