/**
 * Adapted from vercel-labs/workflow-builder-template
 * components/workflow/config/action-config-renderer.tsx (Apache-2.0).
 * Copyright 2025 Vercel, Inc.
 *
 * 本地改动：移除 Jotai 与插件注册表依赖，改为本项目的节点配置字段声明；
 * 模板输入复用已验证的 TemplateBadgeInput，SchemaBuilder 继续使用已有实现。
 */
import { ChevronDown } from 'lucide-react'
import { useState } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { TemplateBadgeInput } from '@/features/workflows/components/template-badge-input'
import { TemplateBadgeTextarea } from '@/features/workflows/components/template-badge-textarea'
import { SchemaBuilder } from '@/features/workflows/components/schema-builder'
import type { SchemaField } from '@workbench-workflow/contracts'
import {
  isFieldGroup,
  type NodeConfigField,
  type NodeConfigFieldBase,
} from './node-config-fields'

type FieldProps = {
  field: NodeConfigFieldBase
  value: string
  onChange: (value: unknown) => void
  disabled?: boolean
}

function TemplateInputField({ field, value, onChange, disabled }: FieldProps) {
  return (
    <TemplateBadgeInput
      disabled={disabled}
      id={field.key}
      onChange={onChange}
      placeholder={field.placeholder}
      value={value}
    />
  )
}

function TemplateTextareaField({ field, value, onChange, disabled }: FieldProps) {
  return (
    <TemplateBadgeTextarea
      disabled={disabled}
      id={field.key}
      onChange={onChange}
      placeholder={field.placeholder}
      rows={field.rows}
      value={value}
    />
  )
}

function TextInputField({ field, value, onChange, disabled }: FieldProps) {
  return (
    <Input
      disabled={disabled}
      id={field.key}
      onChange={(e) => onChange(e.target.value)}
      placeholder={field.placeholder}
      value={value}
    />
  )
}

function NumberInputField({ field, value, onChange, disabled }: FieldProps) {
  return (
    <Input
      disabled={disabled}
      id={field.key}
      min={field.min}
      onChange={(e) => onChange(e.target.value)}
      placeholder={field.placeholder}
      type='number'
      value={value}
    />
  )
}

function SelectField({ field, value, onChange, disabled }: FieldProps) {
  if (!field.options) {
    return null
  }
  return (
    <Select disabled={disabled} onValueChange={onChange} value={value}>
      <SelectTrigger className='w-full' id={field.key}>
        <SelectValue placeholder={field.placeholder} />
      </SelectTrigger>
      <SelectContent>
        {field.options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function SchemaBuilderField({ value, onChange, disabled }: FieldProps) {
  let schema: SchemaField[] = []
  if (value) {
    try {
      schema = JSON.parse(value) as SchemaField[]
    } catch {
      schema = []
    }
  }
  return (
    <SchemaBuilder
      disabled={disabled}
      onChange={(nextSchema) => onChange(JSON.stringify(nextSchema))}
      schema={schema}
    />
  )
}

const FIELD_RENDERERS: Record<
  NodeConfigFieldBase['type'],
  React.ComponentType<FieldProps>
> = {
  'template-input': TemplateInputField,
  'template-textarea': TemplateTextareaField,
  text: TextInputField,
  number: NumberInputField,
  select: SelectField,
  'schema-builder': SchemaBuilderField,
}

function renderField(
  field: NodeConfigFieldBase,
  config: Record<string, unknown>,
  onUpdateConfig: (key: string, value: unknown) => void,
  disabled?: boolean
) {
  if (field.showWhen) {
    const dependentValue = config[field.showWhen.field]
    if (dependentValue !== field.showWhen.equals) {
      return null
    }
  }
  const rawValue = config[field.key]
  const value =
    rawValue === undefined || rawValue === null
      ? field.defaultValue || ''
      : String(rawValue)
  const FieldRenderer = FIELD_RENDERERS[field.type]

  return (
    <div className='space-y-2' key={field.key}>
      <Label className='ml-1' htmlFor={field.key}>
        {field.label}
        {field.required && <span className='text-red-500'>*</span>}
      </Label>
      <FieldRenderer
        disabled={disabled}
        field={field}
        onChange={(val) => onUpdateConfig(field.key, val)}
        value={value}
      />
    </div>
  )
}

function FieldGroup({
  label,
  fields,
  config,
  onUpdateConfig,
  disabled,
  defaultExpanded = false,
}: {
  label: string
  fields: NodeConfigFieldBase[]
  config: Record<string, unknown>
  onUpdateConfig: (key: string, value: unknown) => void
  disabled?: boolean
  defaultExpanded?: boolean
}) {
  const [isExpanded, setIsExpanded] = useState(defaultExpanded)
  return (
    <div className='space-y-2'>
      <button
        className='ml-1 flex items-center gap-1 text-left'
        onClick={() => setIsExpanded(!isExpanded)}
        type='button'
      >
        <span className='text-sm font-medium'>{label}</span>
        <ChevronDown
          className={`text-muted-foreground h-3.5 w-3.5 transition-transform duration-200 ${
            isExpanded ? '' : '-rotate-90'
          }`}
        />
      </button>
      {isExpanded && (
        <div className='border-primary/50 ml-1 space-y-4 border-l-2 py-2 pl-3'>
          {fields.map((field) =>
            renderField(field, config, onUpdateConfig, disabled)
          )}
        </div>
      )}
    </div>
  )
}

type ActionConfigRendererProps = {
  fields: NodeConfigField[]
  config: Record<string, unknown>
  onUpdateConfig: (key: string, value: unknown) => void
  disabled?: boolean
}

/** 将声明式字段定义渲染为配置表单（节点属性面板复用入口） */
export function ActionConfigRenderer({
  fields,
  config,
  onUpdateConfig,
  disabled,
}: ActionConfigRendererProps) {
  return (
    <>
      {fields.map((field) => {
        if (isFieldGroup(field)) {
          return (
            <FieldGroup
              config={config}
              defaultExpanded={field.defaultExpanded}
              disabled={disabled}
              fields={field.fields}
              key={`group-${field.label}`}
              label={field.label}
              onUpdateConfig={onUpdateConfig}
            />
          )
        }
        return renderField(field, config, onUpdateConfig, disabled)
      })}
    </>
  )
}
