import { Plus, RotateCcw, SlidersHorizontal, Trash2 } from 'lucide-react'
import {
  FIELD_NAME_PATTERN,
  type JsonValue,
  type SchemaField,
  type SchemaFieldType,
} from '@workbench-workflow/contracts'
import {
  ensureUniqueIdentifier,
  generateFieldIdentifier,
  shouldAutoSyncIdentifier,
} from '../lib/field-identifier'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldLabel } from '@/components/ui/field'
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
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

export interface SchemaPresetOption {
  label: string
  fields: SchemaField[]
}

type SchemaBuilderProps = {
  schema: SchemaField[]
  onChange: (schema: SchemaField[]) => void
  disabled?: boolean
  level?: number
  addLabel?: string
  emptyText?: string
  presets?: SchemaPresetOption[]
}

const FIELD_TYPE_OPTIONS: Array<{ value: SchemaFieldType; label: string }> = [
  { value: 'string', label: '文本' },
  { value: 'number', label: '数字' },
  { value: 'boolean', label: '布尔' },
  { value: 'object', label: '对象' },
  { value: 'array', label: '列表' },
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

function getFieldNameError(
  name: string,
  index: number,
  schema: SchemaField[]
): string | null {
  const trimmed = name.trim()
  if (!trimmed) return '请填写字段名'
  if (!FIELD_NAME_PATTERN.test(trimmed)) {
    return '不能含空格、点号、@ 或花括号'
  }
  const duplicate = schema.some(
    (item, idx) => idx !== index && item.name.trim() === trimmed
  )
  if (duplicate) return '字段名重复'
  return null
}

/**
 * 紧凑单行字段构建器：
 * 默认每行仅展示「字段名 + 类型 + 必填 + 详情 Popover + 删除」，
 * 默认值与说明按需在 Popover 中补充，大幅降低视觉噪音与面板高度。
 */
export function SchemaBuilder({
  schema,
  onChange,
  disabled,
  level = 0,
  addLabel = '添加字段',
  emptyText,
  presets,
}: SchemaBuilderProps) {
  const addField = () => {
    const nextName = ensureUniqueIdentifier(
      '',
      schema.map((item) => item.name),
      'field'
    )
    onChange([
      ...schema,
      { id: crypto.randomUUID(), label: '', name: nextName, type: 'string' },
    ])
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
    const next = [...schema]
    next[index] = { ...next[index], ...updates }
    if (updates.type) {
      next[index] = resetDependentFields(next[index], updates.type)
    }
    onChange(next)
  }

  const removeField = (index: number) => {
    onChange(schema.filter((_, i) => i !== index))
  }

  const updateNestedFields = (index: number, fields: SchemaField[]) => {
    const next = [...schema]
    next[index] = { ...next[index], fields }
    onChange(next)
  }

  const applyPreset = (preset: SchemaPresetOption) => {
    const existingNames = new Set(schema.map((item) => item.name))
    const toAppend = preset.fields
      .filter((item) => !existingNames.has(item.name))
      .map((item) => ({ ...item, id: crypto.randomUUID() }))
    if (toAppend.length > 0) {
      onChange([...schema, ...toAppend])
    }
  }

  const indentClass =
    level > 0 ? 'ml-2 border-l border-border/80 pl-3' : ''

  return (
    <TooltipProvider delayDuration={300}>
      <div className={cn('flex flex-col gap-2', indentClass)}>
        {schema.length === 0 && emptyText && (
          <p className='text-muted-foreground text-xs'>{emptyText}</p>
        )}

        {schema.length === 0 && presets && presets.length > 0 && (
          <div className='flex flex-wrap items-center gap-1.5'>
            {presets.map((preset) => (
              <Button
                className='h-7 px-2.5 text-xs'
                disabled={disabled}
                key={preset.label}
                onClick={() => applyPreset(preset)}
                size='sm'
                type='button'
                variant='outline'
              >
                <Plus className='size-3' />
                {preset.label}
              </Button>
            ))}
          </div>
        )}

        {schema.length > 0 && (
          <div className='divide-y rounded-md border'>
            {schema.map((field, index) => {
              const fieldId = field.id || `field-${level}-${index}`
              const nameError = getFieldNameError(field.name, index, schema)
              const displayLabel = field.label ?? field.name
              const siblingNames = schema
                .filter((_, idx) => idx !== index)
                .map((item) => item.name)
              const hasExtras =
                Boolean(field.description?.trim()) ||
                field.defaultValue !== undefined

              return (
                <div
                  className='flex flex-col gap-2 px-2.5 py-2'
                  data-testid='schema-field-row'
                  key={fieldId}
                >
                  <div className='flex items-center gap-1.5'>
                    <Input
                      aria-invalid={Boolean(nameError)}
                      aria-label='业务名称'
                      className={cn(
                        'h-8 min-w-0 flex-1 text-xs',
                        nameError && 'border-destructive focus-visible:ring-destructive/20'
                      )}
                      disabled={disabled}
                      id={`field-name-${level}-${index}`}
                      onChange={(event) => {
                        const nextLabel = event.target.value
                        const patch: Partial<SchemaField> = {
                          label: nextLabel,
                        }
                        if (
                          shouldAutoSyncIdentifier({
                            currentName: field.name,
                            prevLabel: field.label,
                            fallbackPrefix: 'field',
                          })
                        ) {
                          patch.name = generateFieldIdentifier(
                            nextLabel,
                            siblingNames,
                            'field'
                          )
                        }
                        updateField(index, patch)
                      }}
                      placeholder='业务名称，如 审核结论'
                      value={displayLabel}
                    />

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
                        aria-label='字段类型'
                        className='h-8 w-[84px] shrink-0 px-2 text-xs'
                        id={`field-type-${level}-${index}`}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {FIELD_TYPE_OPTIONS.map((option) => (
                          <SelectItem
                            className='text-xs'
                            key={option.value}
                            value={option.value}
                          >
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    <Tooltip>
                      <TooltipTrigger asChild>
                        <label
                          className='flex h-8 cursor-pointer items-center px-1'
                          htmlFor={`field-required-${level}-${index}`}
                        >
                          <Checkbox
                            aria-label={`${field.name || `字段 ${index + 1}`} 必填`}
                            checked={Boolean(field.required)}
                            disabled={disabled}
                            id={`field-required-${level}-${index}`}
                            onCheckedChange={(checked) =>
                              updateField(index, { required: checked === true })
                            }
                          />
                        </label>
                      </TooltipTrigger>
                      <TooltipContent side='top'>
                        {field.required ? '必填字段' : '可选字段（勾选设为必填）'}
                      </TooltipContent>
                    </Tooltip>

                    <Popover>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <PopoverTrigger asChild>
                            <Button
                              aria-label={`${displayLabel || `字段 ${index + 1}`} 变量标识与详情`}
                              className={cn(
                                'size-7 shrink-0',
                                nameError
                                  ? 'text-destructive hover:text-destructive'
                                  : hasExtras
                                    ? 'text-foreground bg-muted/60'
                                    : 'text-muted-foreground'
                              )}
                              disabled={disabled}
                              size='icon-sm'
                              type='button'
                              variant='ghost'
                            >
                              <SlidersHorizontal className='size-3.5' />
                            </Button>
                          </PopoverTrigger>
                        </TooltipTrigger>
                        <TooltipContent side='top'>
                          {nameError
                            ? nameError
                            : `变量标识：${field.name || '未设置'}`}
                        </TooltipContent>
                      </Tooltip>
                      <PopoverContent align='end' className='w-72 p-3'>
                        <div className='flex flex-col gap-3'>
                          <Field className='gap-1'>
                            <div className='flex items-center justify-between gap-2'>
                              <FieldLabel
                                className='text-xs'
                                htmlFor={`field-key-${level}-${index}`}
                              >
                                变量标识（英文）
                              </FieldLabel>
                              <Button
                                className='h-6 px-1.5 text-[11px] text-muted-foreground'
                                disabled={disabled || !displayLabel.trim()}
                                onClick={() =>
                                  updateField(index, {
                                    name: generateFieldIdentifier(
                                      displayLabel,
                                      siblingNames,
                                      'field'
                                    ),
                                  })
                                }
                                size='sm'
                                type='button'
                                variant='ghost'
                              >
                                <RotateCcw className='size-3' />
                                重新生成
                              </Button>
                            </div>
                            <Input
                              aria-invalid={Boolean(nameError)}
                              aria-label='变量标识'
                              className={cn(
                                'h-8 font-mono text-xs',
                                nameError &&
                                  'border-destructive focus-visible:ring-destructive/20'
                              )}
                              disabled={disabled}
                              id={`field-key-${level}-${index}`}
                              onChange={(event) =>
                                updateField(index, {
                                  name: event.target.value.trim(),
                                })
                              }
                              placeholder='如 review_comment'
                              value={field.name}
                            />
                            {nameError && (
                              <p className='text-destructive text-[11px] leading-tight'>
                                {nameError}
                              </p>
                            )}
                          </Field>
                          <Field className='gap-1'>
                            <FieldLabel
                              className='text-xs'
                              htmlFor={`field-desc-${level}-${index}`}
                            >
                              字段说明
                            </FieldLabel>
                            <Input
                              className='h-8 text-xs'
                              disabled={disabled}
                              id={`field-desc-${level}-${index}`}
                              onChange={(event) =>
                                updateField(index, {
                                  description: event.target.value,
                                })
                              }
                              placeholder='说明该字段的业务含义'
                              value={field.description || ''}
                            />
                          </Field>
                          <Field className='gap-1'>
                            <FieldLabel
                              className='text-xs'
                              htmlFor={`field-default-${level}-${index}`}
                            >
                              默认值
                            </FieldLabel>
                            <Input
                              className='h-8 text-xs'
                              disabled={disabled}
                              id={`field-default-${level}-${index}`}
                              onChange={(event) =>
                                updateField(index, {
                                  defaultValue: parseDefaultValue(
                                    event.target.value,
                                    field.type
                                  ),
                                })
                              }
                              placeholder='未传入时使用的默认值'
                              value={defaultValueToInput(field)}
                            />
                          </Field>
                        </div>
                      </PopoverContent>
                    </Popover>

                    <Button
                      aria-label={`删除字段 ${field.name || index + 1}`}
                      className='text-muted-foreground hover:text-destructive size-7 shrink-0'
                      disabled={disabled}
                      onClick={() => removeField(index)}
                      size='icon-sm'
                      type='button'
                      variant='ghost'
                    >
                      <Trash2 className='size-3.5' />
                    </Button>
                  </div>

                  {nameError && (
                    <p className='text-destructive text-[11px] leading-tight'>
                      {nameError}
                    </p>
                  )}

                  {field.description?.trim() && !nameError && (
                    <p className='text-muted-foreground truncate text-[11px] leading-tight'>
                      {field.description}
                    </p>
                  )}

                  {field.type === 'array' && (
                    <div className='flex items-center gap-2 pl-1'>
                      <span className='text-muted-foreground shrink-0 text-[11px]'>
                        列表项类型
                      </span>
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
                          aria-label='列表元素类型'
                          className='h-7 w-28 text-xs'
                          id={`field-item-type-${level}-${index}`}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {ITEM_TYPE_OPTIONS.map((option) => (
                            <SelectItem
                              className='text-xs'
                              key={option.value}
                              value={option.value}
                            >
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}

                  {(field.type === 'object' ||
                    (field.type === 'array' &&
                      field.itemType === 'object')) && (
                    <div className='pt-1'>
                      <SchemaBuilder
                        addLabel='添加子字段'
                        disabled={disabled}
                        level={level + 1}
                        onChange={(fields) => updateNestedFields(index, fields)}
                        schema={field.fields || []}
                      />
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        <Button
          className='h-8 w-full text-xs'
          disabled={disabled}
          onClick={addField}
          size='sm'
          type='button'
          variant='outline'
        >
          <Plus className='size-3.5' />
          {addLabel}
        </Button>
      </div>
    </TooltipProvider>
  )
}
