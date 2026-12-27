import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { JsonValue, SchemaField } from '@workbench-workflow/contracts'
import { ChevronDown } from 'lucide-react'
import { toast } from 'sonner'
import { InfoTooltip } from '@/components/info-tooltip'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import * as opsApi from '@/features/operations/api'
import { rawToStartInput } from '@/features/operations/start-input-form'
import {
  buildCron,
  defaultScheduleState,
  describeSchedule,
  initialInputStates,
  parseScheduleState,
  SCHEDULE_MODE_OPTIONS,
  statesFromTriggerConfig,
  TIMEZONE_OPTIONS,
  triggerTypeDescription,
  validateScheduleState,
  WEEKDAY_OPTIONS,
  type ScheduleMode,
  type ScheduleState,
  type TriggerInputState,
  type TriggerType,
} from './trigger-config'

interface TriggerFormDialogProps {
  workflowId: string
  workflowName: string
  startSchema: SchemaField[]
  editing: opsApi.TriggerView | null
  onOpenChange: (open: boolean) => void
  onSaved: () => void | Promise<void>
}

/**
 * 开始节点上的触发器创建/编辑弹窗：
 * 由开始输入定义生成可视化取值配置，定时/时区使用表单而不是手写 JSON。
 * 父组件按 open 条件挂载本组件，并通过 editing?.id 作为 key 重置初始状态。
 */
export function TriggerFormDialog({
  workflowId,
  workflowName: _workflowName,
  startSchema,
  editing,
  onOpenChange,
  onSaved,
}: TriggerFormDialogProps) {
  const initialConfig = editing?.config ?? {}
  const parsedSchedule =
    editing?.type === 'schedule'
      ? parseScheduleState(initialConfig)
      : defaultScheduleState()
  const parsedStates = editing
    ? statesFromTriggerConfig(startSchema, editing.type, initialConfig)
    : {
        states: initialInputStates(startSchema, 'manual' as TriggerType),
        extraMapping: {},
        extraStatic: {},
      }

  const [formName, setFormName] = useState(editing?.name ?? '')
  const [formType, setFormType] = useState<TriggerType>(
    editing?.type ?? 'manual'
  )
  const [schedule, setSchedule] = useState<ScheduleState>(parsedSchedule)
  const [webhookSecret, setWebhookSecret] = useState(() => {
    const secret = initialConfig.secret
    return typeof secret === 'string' ? secret : ''
  })
  const [fieldStates, setFieldStates] = useState<
    Record<string, TriggerInputState>
  >(parsedStates.states)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [nameError, setNameError] = useState<string | null>(null)
  const [secretError, setSecretError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [showErrors, setShowErrors] = useState(false)
  const [saving, setSaving] = useState(false)
  const [extraMapping, setExtraMapping] = useState<Record<string, JsonValue>>(
    parsedStates.extraMapping
  )
  const [extraStatic, setExtraStatic] = useState<Record<string, JsonValue>>(
    parsedStates.extraStatic
  )
  const [scheduleMapping, setScheduleMapping] =
    useState<Record<string, JsonValue> | null>(() => {
      if (editing?.type !== 'schedule') return null
      const raw = initialConfig.inputMapping
      return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as Record<string, JsonValue>)
        : null
    })

  const handleTypeChange = (next: TriggerType) => {
    setFormType(next)
    setWebhookSecret('')
    setSecretError(null)
    setFieldErrors({})
    setExtraMapping({})
    setExtraStatic({})
    setScheduleMapping(null)
    setFieldStates(initialInputStates(startSchema, next))
  }

  const scheduleCron = formType === 'schedule' ? buildCron(schedule) : ''
  const scheduleValidationError =
    formType === 'schedule' ? validateScheduleState(schedule) : null
  const schedulePreviewQuery = useQuery({
    queryKey: ['schedule-preview', scheduleCron, schedule.zoneId],
    queryFn: ({ signal }) =>
      opsApi.previewSchedule(scheduleCron, schedule.zoneId, signal),
    enabled: formType === 'schedule' && scheduleValidationError === null,
    retry: false,
    staleTime: 0,
  })

  /** 把表单汇总为后端配置，同时返回字段与整体校验错误 */
  const collectConfig = (): {
    config: Record<string, JsonValue>
    fieldErrors: Record<string, string>
    formError: string | null
  } => {
    const nextFieldErrors: Record<string, string> = {}
    let config: Record<string, JsonValue>

    if (formType === 'schedule') {
      const formError = validateScheduleState(schedule)
      const staticInput: Record<string, JsonValue> = { ...extraStatic }
      for (const field of startSchema) {
        const state = fieldStates[field.name] ?? {
          source: 'unmapped',
          value: '',
        }
        if (state.source !== 'literal') {
          if (field.required) {
            nextFieldErrors[field.name] = '必填字段需要填写固定值'
          }
          continue
        }
        const conversion = rawToStartInput([field], {
          [field.name]: state.value,
        })
        if (conversion.errors[field.name]) {
          nextFieldErrors[field.name] = conversion.errors[field.name]
        } else if (conversion.value[field.name] !== undefined) {
          staticInput[field.name] = conversion.value[field.name]
        }
      }
      config = {
        cronExpression: buildCron(schedule),
        zoneId: schedule.zoneId,
        staticInput,
        ...(scheduleMapping ? { inputMapping: scheduleMapping } : {}),
      }
      return { config, fieldErrors: nextFieldErrors, formError }
    }

    const inputMapping: Record<string, JsonValue> = { ...extraMapping }
    for (const field of startSchema) {
      const state = fieldStates[field.name] ?? {
        source: 'unmapped',
        value: '',
      }
      if (state.source === 'unmapped') {
        if (field.required) {
          nextFieldErrors[field.name] = '必填字段需要设置取值方式'
        }
        continue
      }
      if (state.source === 'payload') {
        inputMapping[field.name] = {
          source: 'payload',
          path: state.value.trim() || field.name,
        }
        continue
      }
      const conversion = rawToStartInput([field], {
        [field.name]: state.value,
      })
      if (conversion.errors[field.name]) {
        nextFieldErrors[field.name] = conversion.errors[field.name]
      } else if (conversion.value[field.name] !== undefined) {
        inputMapping[field.name] = {
          source: 'literal',
          value: conversion.value[field.name],
        }
      }
    }

    const hasMapping = Object.keys(inputMapping).length > 0
    const secret = webhookSecret.trim()
    if (formType === 'webhook') {
      config = {
        ...(hasMapping ? { inputMapping } : {}),
        ...(secret ? { secret } : {}),
      }
    } else {
      config = hasMapping ? { inputMapping } : {}
    }
    return { config, fieldErrors: nextFieldErrors, formError: null }
  }

  const configPreview = JSON.stringify(collectConfig().config, null, 2)

  const updateFieldState = (
    name: string,
    patch: Partial<TriggerInputState>
  ) => {
    setFieldStates((prev) => ({
      ...prev,
      [name]: {
        ...(prev[name] ?? { source: 'unmapped', value: '' }),
        ...patch,
      },
    }))
    setFieldErrors((prev) => {
      if (!(name in prev)) return prev
      const next = { ...prev }
      delete next[name]
      return next
    })
  }

  const submit = async () => {
    const nextNameError = formName.trim() ? null : '请填写触发器名称'
    setNameError(nextNameError)
    const nextSecretError =
      formType === 'webhook' &&
      webhookSecret.trim().length > 0 &&
      webhookSecret.trim().length < 8
        ? '调用密钥至少需要 8 位'
        : null
    setSecretError(nextSecretError)
    const collected = collectConfig()
    const hasFieldErrors = Object.keys(collected.fieldErrors).length > 0
    setFieldErrors(collected.fieldErrors)
    const nextFormError =
      collected.formError ??
      (hasFieldErrors ? '请先修正开始输入的取值' : null)
    setFormError(nextFormError)
    setShowErrors(true)
    if (nextNameError || nextSecretError || nextFormError || hasFieldErrors) {
      return
    }
    setSaving(true)
    try {
      if (editing) {
        await opsApi.updateTrigger(editing.id, {
          name: formName.trim(),
          config: collected.config,
        })
        toast.success('触发器已更新')
      } else {
        await opsApi.createTrigger(workflowId, {
          name: formName.trim(),
          type: formType,
          config: collected.config,
          enabled: true,
        })
        toast.success('触发器已创建')
      }
      await onSaved()
      onOpenChange(false)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open && saving) return
        onOpenChange(open)
      }}
      open
    >
      <DialogContent className='flex max-h-[88dvh] flex-col overflow-hidden sm:max-w-xl'>
        <DialogHeader>
          <DialogTitle>{editing ? '编辑触发器' : '添加触发方式'}</DialogTitle>
        </DialogHeader>
        <FieldGroup className='-mx-1 min-h-0 gap-4 overflow-y-auto px-1 pb-1'>
          <Field data-invalid={nameError !== null || undefined}>
            <FieldLabel htmlFor='trigger-name'>
              名称
              <span className='text-destructive' aria-hidden='true'>
                *
              </span>
            </FieldLabel>
            <Input
              aria-invalid={nameError !== null || undefined}
              autoFocus
              id='trigger-name'
              onChange={(event) => {
                setFormName(event.target.value)
                if (nameError) setNameError(null)
              }}
              placeholder='例如：每日生成日报'
              value={formName}
            />
            {nameError && <FieldError>{nameError}</FieldError>}
          </Field>

          <Field>
            <FieldLabel className='flex items-center gap-1.5'>
              触发方式
              <InfoTooltip content={triggerTypeDescription(formType)} />
            </FieldLabel>
            <ToggleGroup
              disabled={editing !== null || saving}
              onValueChange={(value) => {
                if (
                  value === 'manual' ||
                  value === 'schedule' ||
                  value === 'webhook'
                ) {
                  handleTypeChange(value)
                }
              }}
              type='single'
              value={formType}
              variant='outline'
            >
              <ToggleGroupItem value='manual'>手动触发</ToggleGroupItem>
              <ToggleGroupItem value='schedule'>定时调度</ToggleGroupItem>
              <ToggleGroupItem value='webhook'>Webhook</ToggleGroupItem>
            </ToggleGroup>
          </Field>

          {formType === 'schedule' && (
            <div className='flex flex-col gap-4 rounded-lg border p-4'>
              <Field>
                <FieldLabel>重复频率</FieldLabel>
                <ToggleGroup
                  onValueChange={(value) => {
                    if (
                      value === 'daily' ||
                      value === 'weekdays' ||
                      value === 'weekly' ||
                      value === 'hourly' ||
                      value === 'custom'
                    ) {
                      setSchedule((prev) => ({
                        ...prev,
                        mode: value as ScheduleMode,
                      }))
                    }
                  }}
                  type='single'
                  value={schedule.mode}
                  variant='outline'
                >
                  {SCHEDULE_MODE_OPTIONS.map((option) => (
                    <ToggleGroupItem className='max-sm:px-1.5 max-sm:text-xs' key={option.value} value={option.value}>
                      {option.label}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </Field>

              <div className='grid gap-4 sm:grid-cols-2'>
                {(schedule.mode === 'daily' ||
                  schedule.mode === 'weekdays' ||
                  schedule.mode === 'weekly') && (
                  <Field>
                    <FieldLabel htmlFor='trigger-schedule-time'>
                      执行时间
                    </FieldLabel>
                    <Input
                      id='trigger-schedule-time'
                      onChange={(event) =>
                        setSchedule((prev) => ({
                          ...prev,
                          time: event.target.value,
                        }))
                      }
                      type='time'
                      value={schedule.time}
                    />
                  </Field>
                )}
                {schedule.mode === 'weekly' && (
                  <Field>
                    <FieldLabel htmlFor='trigger-schedule-weekday'>
                      星期
                    </FieldLabel>
                    <Select
                      onValueChange={(value) =>
                        setSchedule((prev) => ({ ...prev, weekday: value }))
                      }
                      value={schedule.weekday}
                    >
                      <SelectTrigger
                        className='w-full'
                        id='trigger-schedule-weekday'
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {WEEKDAY_OPTIONS.map((option) => (
                            <SelectItem key={option.value} value={option.value}>
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                )}
                {schedule.mode === 'hourly' && (
                  <Field>
                    <FieldLabel htmlFor='trigger-schedule-minute'>
                      每小时的第几分钟
                    </FieldLabel>
                    <Input
                      id='trigger-schedule-minute'
                      max={59}
                      min={0}
                      onChange={(event) =>
                        setSchedule((prev) => ({
                          ...prev,
                          minute: event.target.value,
                        }))
                      }
                      type='number'
                      value={schedule.minute}
                    />
                  </Field>
                )}
                {schedule.mode === 'custom' && (
                  <Field className='sm:col-span-2'>
                    <FieldLabel
                      className='flex items-center gap-1.5'
                      htmlFor='trigger-schedule-cron'
                    >
                      Cron 表达式
                      <InfoTooltip content='5 段：分 时 日 月 周；例如 0 9 * * 1-5 表示工作日 09:00' />
                    </FieldLabel>
                    <Input
                      className='font-mono'
                      id='trigger-schedule-cron'
                      onChange={(event) =>
                        setSchedule((prev) => ({
                          ...prev,
                          cron: event.target.value,
                        }))
                      }
                      placeholder='0 9 * * 1-5'
                      value={schedule.cron}
                    />
                  </Field>
                )}
                <Field>
                  <FieldLabel htmlFor='trigger-schedule-zone'>时区</FieldLabel>
                  <Select
                    onValueChange={(value) =>
                      setSchedule((prev) => ({ ...prev, zoneId: value }))
                    }
                    value={schedule.zoneId}
                  >
                    <SelectTrigger className='w-full' id='trigger-schedule-zone'>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {TIMEZONE_OPTIONS.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                        {!TIMEZONE_OPTIONS.some(
                          (option) => option.value === schedule.zoneId
                        ) && (
                          <SelectItem value={schedule.zoneId}>
                            {schedule.zoneId}
                          </SelectItem>
                        )}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
              </div>

              {scheduleValidationError === null ? (
                <Alert>
                  <AlertTitle>运行时间预览</AlertTitle>
                  <AlertDescription aria-live='polite'>
                    <p>{describeSchedule(scheduleCron, schedule.zoneId)}</p>
                    {schedulePreviewQuery.isPending && (
                      <p className='mt-2 flex items-center gap-2 text-muted-foreground'>
                        <Spinner className='size-3.5' /> 正在按服务端调度规则计算…
                      </p>
                    )}
                    {schedulePreviewQuery.isSuccess && (
                      <ol className='mt-2 grid gap-1 tabular-nums text-foreground'>
                        {schedulePreviewQuery.data.occurrences.map((occurrence, index) => (
                          <li className='flex flex-wrap gap-x-2' key={occurrence.at}>
                            <span className='text-muted-foreground'>第 {index + 1} 次</span>
                            <span>{occurrence.weekday}</span>
                            <time dateTime={occurrence.at}>{occurrence.localDateTime}</time>
                          </li>
                        ))}
                      </ol>
                    )}
                    {schedulePreviewQuery.isError && (
                      <p className='mt-2 text-destructive' role='alert'>
                        预览失败：
                        {schedulePreviewQuery.error instanceof Error
                          ? schedulePreviewQuery.error.message
                          : '暂时无法计算预计触发时间'}
                      </p>
                    )}
                  </AlertDescription>
                </Alert>
              ) : (
                <Alert variant='destructive'>
                  <AlertTitle>时间设置需要修正</AlertTitle>
                  <AlertDescription>
                    {scheduleValidationError}
                  </AlertDescription>
                </Alert>
              )}
            </div>
          )}

          {formType === 'webhook' && (
            <Field data-invalid={secretError !== null || undefined}>
              <FieldLabel
                className='flex items-center gap-1.5'
                htmlFor='trigger-webhook-secret'
              >
                调用密钥（可选）
                <InfoTooltip content='设置后，调用方需在请求头 x-webhook-secret 中提供相同密钥；创建后可在开始节点复制调用地址。' />
              </FieldLabel>
              <Input
                aria-invalid={secretError !== null || undefined}
                id='trigger-webhook-secret'
                onChange={(event) => {
                  setWebhookSecret(event.target.value)
                  if (secretError) setSecretError(null)
                }}
                placeholder='至少 8 位，不填则无需密钥'
                value={webhookSecret}
              />
              {secretError && <FieldError>{secretError}</FieldError>}
            </Field>
          )}

          <div className='flex flex-col gap-3'>
            <div className='flex items-center gap-1.5'>
              <span className='text-sm font-medium'>开始输入取值</span>
              <InfoTooltip
                content={
                  formType === 'schedule'
                    ? '定时触发没有请求内容，必填字段需要填写固定值。'
                    : formType === 'webhook'
                      ? '每个字段可以填写固定值，或从 Webhook 请求内容中读取。'
                      : '每个字段可以填写固定值，或从触发请求内容中读取；触发一次时按这里填写请求内容。'
                }
              />
            </div>
            {startSchema.length === 0 ? (
              <p className='text-sm text-muted-foreground'>
                该工作流没有开始输入字段，触发时会直接启动。
              </p>
            ) : (
              <FieldGroup className='gap-4'>
                {startSchema.map((field) => {
                  const state = fieldStates[field.name] ?? {
                    source: 'unmapped' as const,
                    value: '',
                  }
                  const fieldId = `trigger-field-${field.name}`
                  const displayLabel =
                    field.label || field.description || field.name
                  const error = fieldErrors[field.name]
                  const showError = Boolean(error) && showErrors
                  return (
                    <Field data-invalid={showError || undefined} key={field.name}>
                      <FieldLabel
                        className='flex items-center gap-1.5'
                        htmlFor={`${fieldId}-source`}
                      >
                        <span>
                          {displayLabel}
                          {field.required && (
                            <span className='text-destructive' aria-hidden='true'>
                              *
                            </span>
                          )}
                          {displayLabel !== field.name && (
                            <span className='text-muted-foreground font-normal'>
                              （{field.name}）
                            </span>
                          )}
                        </span>
                        {state.source === 'payload' && (
                          <InfoTooltip
                            content={`填写请求内容中的字段路径，例如 topic 或 form.topic；留空时读取同名字段 ${field.name}。`}
                          />
                        )}
                      </FieldLabel>
                      <Select
                        onValueChange={(value) => {
                          if (
                            value === 'payload' ||
                            value === 'literal' ||
                            value === 'unmapped'
                          ) {
                            updateFieldState(field.name, {
                              source: value,
                              value:
                                value === 'payload'
                                  ? state.source === 'payload'
                                    ? state.value
                                    : field.name
                                  : value === 'literal'
                                    ? state.source === 'literal'
                                      ? state.value
                                      : field.type === 'boolean'
                                        ? 'false'
                                        : ''
                                    : '',
                            })
                          }
                        }}
                        value={state.source}
                      >
                        <SelectTrigger
                          aria-invalid={showError || undefined}
                          className='w-full'
                          id={`${fieldId}-source`}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            {formType !== 'schedule' && (
                              <SelectItem value='payload'>
                                从请求字段读取
                              </SelectItem>
                            )}
                            <SelectItem value='literal'>固定值</SelectItem>
                            {!field.required && (
                              <SelectItem value='unmapped'>不传入</SelectItem>
                            )}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                      {state.source === 'payload' && (
                        <Input
                          aria-invalid={showError || undefined}
                          id={fieldId}
                          onChange={(event) =>
                            updateFieldState(field.name, {
                              value: event.target.value,
                            })
                          }
                          placeholder={field.name}
                          value={state.value}
                        />
                      )}
                      {state.source === 'literal' &&
                        (field.type === 'object' ||
                        field.type === 'array' ? (
                          <Textarea
                            aria-invalid={showError || undefined}
                            className='min-h-20 font-mono text-xs'
                            id={fieldId}
                            onChange={(event) =>
                              updateFieldState(field.name, {
                                value: event.target.value,
                              })
                            }
                            placeholder={field.type === 'array' ? '[]' : '{}'}
                            value={state.value}
                          />
                        ) : field.type === 'boolean' ? (
                          <Select
                            onValueChange={(value) =>
                              updateFieldState(field.name, { value })
                            }
                            value={state.value === 'true' ? 'true' : 'false'}
                          >
                            <SelectTrigger className='w-full' id={fieldId}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectGroup>
                                <SelectItem value='true'>是</SelectItem>
                                <SelectItem value='false'>否</SelectItem>
                              </SelectGroup>
                            </SelectContent>
                          </Select>
                        ) : (
                          <Input
                            aria-invalid={showError || undefined}
                            id={fieldId}
                            onChange={(event) =>
                              updateFieldState(field.name, {
                                value: event.target.value,
                              })
                            }
                            placeholder={
                              field.required ? '请填写固定值' : '可留空'
                            }
                            type={
                              field.type === 'number'
                                ? 'number'
                                : field.type === 'datetime'
                                  ? 'datetime-local'
                                  : 'text'
                            }
                            value={state.value}
                          />
                        ))}
                      {showError && <FieldError>{error}</FieldError>}
                    </Field>
                  )
                })}
              </FieldGroup>
            )}
          </div>

          <Collapsible>
            <CollapsibleTrigger asChild>
              <Button
                className='w-fit'
                size='sm'
                type='button'
                variant='outline'
              >
                <ChevronDown data-icon='inline-start' />
                高级配置（JSON）
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <Field className='mt-3'>
                <FieldLabel
                  className='flex items-center gap-1.5'
                  htmlFor='trigger-config'
                >
                  生成的配置（只读）
                  <InfoTooltip content='以上内容由表单自动生成，用于核对或排查问题；日常使用无需手动编辑。' />
                </FieldLabel>
                <Textarea
                  className='min-h-36 font-mono text-xs'
                  id='trigger-config'
                  readOnly
                  value={configPreview}
                />
              </Field>
            </CollapsibleContent>
          </Collapsible>
        </FieldGroup>

        {formError && (
          <Alert variant='destructive'>
            <AlertTitle>保存触发器失败</AlertTitle>
            <AlertDescription>{formError}</AlertDescription>
          </Alert>
        )}
        <DialogFooter className='shrink-0'>
          <Button
            disabled={saving}
            onClick={() => onOpenChange(false)}
            variant='outline'
          >
            取消
          </Button>
          <Button disabled={saving} onClick={() => void submit()}>
            {saving && <Spinner data-icon='inline-start' />}
            {editing ? '保存修改' : '创建触发器'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
