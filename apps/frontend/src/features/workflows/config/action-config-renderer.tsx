import type { SchemaField } from '@workbench-workflow/contracts'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SchemaBuilder } from '@/features/workflows/components/schema-builder'
import { TemplateBadgeInput } from '@/features/workflows/components/template-badge-input'
import { TemplateBadgeTextarea } from '@/features/workflows/components/template-badge-textarea'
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
    <Field className='gap-1.5' key={field.key}>
      <FieldLabel className='text-xs' htmlFor={field.key}>
        {field.label}
        {field.required && <span className='text-destructive'>*</span>}
      </FieldLabel>
      <FieldRenderer
        disabled={disabled}
        field={field}
        onChange={(val) => onUpdateConfig(field.key, val)}
        value={value}
      />
    </Field>
  )
}

type ActionConfigRendererProps = {
  fields: NodeConfigField[]
  config: Record<string, unknown>
  onUpdateConfig: (key: string, value: unknown) => void
  disabled?: boolean
}

/** 将声明式字段定义渲染为官方 shadcn FieldGroup + Accordion 表单 */
export function ActionConfigRenderer({
  fields,
  config,
  onUpdateConfig,
  disabled,
}: ActionConfigRendererProps) {
  const flatFields = fields.filter((f): f is NodeConfigFieldBase => !isFieldGroup(f))
  const groupFields = fields.filter(isFieldGroup)
  const defaultOpenGroups = groupFields
    .filter((group) => group.defaultExpanded)
    .map((group) => group.label)

  return (
    <FieldGroup className='gap-4'>
      {flatFields.map((field) =>
        renderField(field, config, onUpdateConfig, disabled)
      )}
      {groupFields.length > 0 && (
        <Accordion defaultValue={defaultOpenGroups} type='multiple'>
          {groupFields.map((group) => (
            <AccordionItem key={group.label} value={group.label}>
              <AccordionTrigger className='py-2.5 text-xs font-medium'>
                {group.label}
              </AccordionTrigger>
              <AccordionContent>
                <FieldGroup className='gap-3 pt-1'>
                  {group.fields.map((field) =>
                    renderField(field, config, onUpdateConfig, disabled)
                  )}
                </FieldGroup>
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      )}
    </FieldGroup>
  )
}
