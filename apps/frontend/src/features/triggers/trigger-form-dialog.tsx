import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { JsonValue, SchemaField } from '@workbench-workflow/contracts'
import { ChevronDown, Plus, Trash2 } from 'lucide-react'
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
  buildEventTriggerPayload,
  defaultEventState,
  defaultScheduleState,
  describeSchedule,
  extractEventPayloadFields,
  initialInputStates,
  parseEventState,
  parseScheduleState,
  SCHEDULE_MODE_OPTIONS,
  statesFromTriggerConfig,
  TIMEZONE_OPTIONS,
  triggerTypeDescription,
  validateScheduleState,
  WEEKDAY_OPTIONS,
  type EventFilterOp,
  type EventTriggerState,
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
  const parsedEvent =
    editing?.type === 'event'
      ? parseEventState(initialConfig)
      : defaultEventState()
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
  const [eventState, setEventState] = useState<EventTriggerState>(parsedEvent)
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
    setEventState(defaultEventState())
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
  const eventCatalogQuery = useQuery({
    queryKey: ['workbench-event-catalog'],
    queryFn: ({ signal }) => opsApi.listEventCatalog(signal),
    enabled: formType === 'event',
    retry: false,
    staleTime: 30_000,
  })
  const eventSubscriptionsQuery = useQuery({
    queryKey: ['workbench-event-subscriptions'],
    queryFn: ({ signal }) => opsApi.listEventSubscriptions(signal),
    enabled: formType === 'event',
    retry: false,
    staleTime: 15_000,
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
    if (formType === 'event') {
      const eventPayload = buildEventTriggerPayload(eventState)
      config = {
        sourceApp: eventPayload.sourceApp,
        eventKey: eventPayload.eventKey,
        version: eventPayload.version,
        ...(eventPayload.filter && eventPayload.filter.length > 0
          ? { filter: eventPayload.filter }
          : {}),
        ...(hasMapping ? { inputMapping } : {}),
        staticInput: extraStatic,
      }
      return {
        config,
        fieldErrors: nextFieldErrors,
        formError: eventPayload.error,
      }
    }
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
                  value === 'event'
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
              <ToggleGroupItem value='event'>平台事件</ToggleGroupItem>
              {editing?.type === 'webhook' && (
                <ToggleGroupItem disabled value='webhook'>
                  Webhook
                </ToggleGroupItem>
              )}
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

          {formType === 'event' && (() => {
            const catalogItems = eventCatalogQuery.data ?? []
            const catalogMap = new Map(
              catalogItems.map((item) => [
                `${item.sourceApp}/${item.eventKey}@${item.version}`,
                item,
              ])
            )
            const subscribedEvents: Array<{
              key: string
              sourceApp: string
              eventKey: string
              version: number
              name?: string
              payloadSchema?: Record<string, unknown>
              unavailable?: boolean
            }> = []
            const seenKeys = new Set<string>()
            for (const sub of eventSubscriptionsQuery.data ?? []) {
              if (!sub.enabled || sub.paused || sub.available === false) continue
              if (
                sub.sourceApp === 'workbench' &&
                sub.eventKey.startsWith('agent.run.')
              ) {
                continue
              }
              const key = `${sub.sourceApp}/${sub.eventKey}@${sub.version}`
              if (seenKeys.has(key)) continue
              seenKeys.add(key)
              const cat = catalogMap.get(key)
              subscribedEvents.push({
                key,
                sourceApp: sub.sourceApp,
                eventKey: sub.eventKey,
                version: sub.version,
                name: sub.name ?? cat?.name,
                payloadSchema: cat?.payloadSchema,
              })
            }
            const selectedCatalogKey =
              eventState.sourceApp.trim() && eventState.eventKey.trim()
                ? `${eventState.sourceApp.trim()}/${eventState.eventKey.trim()}@${eventState.version.trim()}`
                : ''
            if (
              selectedCatalogKey &&
              !seenKeys.has(selectedCatalogKey) &&
              editing?.type === 'event'
            ) {
              const cat = catalogMap.get(selectedCatalogKey)
              subscribedEvents.push({
                key: selectedCatalogKey,
                sourceApp: eventState.sourceApp.trim(),
                eventKey: eventState.eventKey.trim(),
                version: Number(eventState.version.trim()) || 1,
                name: cat?.name,
                payloadSchema: cat?.payloadSchema,
                unavailable: true,
              })
            }
            const matchedEvent = subscribedEvents.find(
              (item) => item.key === selectedCatalogKey
            )
            const payloadFields = extractEventPayloadFields(
              matchedEvent?.payloadSchema
            )
            const fieldMetaMap = new Map(
              payloadFields.map((field) => [field.name, field])
            )
            const loadingEvents =
              eventSubscriptionsQuery.isPending || eventCatalogQuery.isPending
            return (
              <div className='flex flex-col gap-4 rounded-lg border p-4'>
                <Field>
                  <FieldLabel className='flex items-center gap-1.5'>
                    选择已订阅事件
                    <span className='text-destructive' aria-hidden='true'>
                      *
                    </span>
                    <InfoTooltip content='仅展示在 Workbench 应用管理中已订阅并启用的业务事件；如需监听其他事件，请先在应用管理 → 事件订阅中添加。' />
                  </FieldLabel>
                  {loadingEvents ? (
                    <div className='flex items-center gap-2 text-xs text-muted-foreground'>
                      <Spinner className='size-3.5' /> 正在加载已订阅事件…
                    </div>
                  ) : eventSubscriptionsQuery.isError ? (
                    <p className='text-xs text-destructive'>
                      加载已订阅事件失败，请稍后重试。
                    </p>
                  ) : subscribedEvents.length > 0 ? (
                    <Select
                      onValueChange={(value) => {
                        const found = subscribedEvents.find(
                          (item) => item.key === value
                        )
                        if (!found) return
                        const nextAllowed = new Set(
                          extractEventPayloadFields(found.payloadSchema).map(
                            (field) => field.name
                          )
                        )
                        setEventState((prev) => ({
                          sourceApp: found.sourceApp,
                          eventKey: found.eventKey,
                          version: String(found.version),
                          filters:
                            nextAllowed.size > 0
                              ? prev.filters.filter((row) =>
                                  nextAllowed.has(row.field)
                                )
                              : prev.filters,
                        }))
                        if (formError) setFormError(null)
                      }}
                      value={matchedEvent ? selectedCatalogKey : ''}
                    >
                      <SelectTrigger className='w-full'>
                        <SelectValue placeholder='请选择要监听的已订阅事件' />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {subscribedEvents.map((item) => (
                            <SelectItem key={item.key} value={item.key}>
                              {item.name ? `${item.name} · ` : ''}
                              {item.sourceApp}/{item.eventKey}@v{item.version}
                              {item.unavailable ? '（当前未在平台启用）' : ''}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  ) : (
                    <p className='text-xs text-muted-foreground'>
                      当前没有已启用的业务事件订阅，请先在 Workbench 应用管理 → 应用能力 → 事件 中添加并启用订阅。
                    </p>
                  )}
                </Field>

                {matchedEvent && (
                  <p className='text-xs text-muted-foreground'>
                    来源应用：{matchedEvent.sourceApp} · 事件标识：
                    {matchedEvent.eventKey} · 版本：v{matchedEvent.version}
                  </p>
                )}

                {payloadFields.length > 0 && (
                  <p className='text-xs text-muted-foreground'>
                    可用事件字段：
                    {payloadFields
                      .map((field) =>
                        field.label !== field.name
                          ? `${field.label}（${field.name}）`
                          : field.name
                      )
                      .join('、')}
                  </p>
                )}

                <div className='flex flex-col gap-2.5'>
                  <div className='flex items-center justify-between'>
                    <FieldLabel className='flex items-center gap-1.5'>
                      过滤条件（可选）
                      <InfoTooltip content='仅当事件载荷满足所有条件时才触发工作流；多值用英文或中文逗号分隔。' />
                    </FieldLabel>
                    <Button
                      disabled={eventState.filters.length >= 12}
                      onClick={() => {
                        const usedFields = new Set(
                          eventState.filters.map((item) => item.field)
                        )
                        const preferred =
                          payloadFields.find(
                            (field) =>
                              field.name === 'templateCode' &&
                              !usedFields.has(field.name)
                          ) ??
                          payloadFields.find(
                            (field) => !usedFields.has(field.name)
                          ) ??
                          payloadFields[0]
                        setEventState((prev) => ({
                          ...prev,
                          filters: [
                            ...prev.filters,
                            {
                              field: preferred?.name ?? '',
                              op: 'eq',
                              value: '',
                            },
                          ],
                        }))
                      }}
                      size='sm'
                      type='button'
                      variant='outline'
                    >
                      <Plus className='size-3.5' />
                      添加条件
                    </Button>
                  </div>
                  {eventState.filters.map((row, index) => {
                    const selectedField = fieldMetaMap.get(row.field)
                    const hasCustomField =
                      Boolean(row.field) && !selectedField
                    return (
                      <div className='flex flex-col gap-1' key={index}>
                        <div className='grid items-center gap-2 sm:grid-cols-[1.2fr_124px_1fr_32px]'>
                          {payloadFields.length > 0 ? (
                            <Select
                              onValueChange={(value) =>
                                setEventState((prev) => ({
                                  ...prev,
                                  filters: prev.filters.map((item, i) =>
                                    i === index
                                      ? { ...item, field: value }
                                      : item
                                  ),
                                }))
                              }
                              value={row.field}
                            >
                              <SelectTrigger
                                aria-label={`过滤字段 ${index + 1}`}
                                className='w-full'
                              >
                                <SelectValue placeholder='选择要筛选的字段' />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectGroup>
                                  {payloadFields.map((field) => (
                                    <SelectItem
                                      key={field.name}
                                      value={field.name}
                                    >
                                      {field.label !== field.name
                                        ? `${field.label}（${field.name}）`
                                        : field.name}
                                    </SelectItem>
                                  ))}
                                  {hasCustomField && (
                                    <SelectItem value={row.field}>
                                      {row.field}
                                    </SelectItem>
                                  )}
                                </SelectGroup>
                              </SelectContent>
                            </Select>
                          ) : (
                            <Input
                              aria-label={`过滤字段 ${index + 1}`}
                              onChange={(event) =>
                                setEventState((prev) => ({
                                  ...prev,
                                  filters: prev.filters.map((item, i) =>
                                    i === index
                                      ? { ...item, field: event.target.value }
                                      : item
                                  ),
                                }))
                              }
                              placeholder='输入事件字段名'
                              value={row.field}
                            />
                          )}
                          <Select
                            onValueChange={(value) => {
                              if (
                                value === 'eq' ||
                                value === 'in' ||
                                value === 'exists'
                              ) {
                                setEventState((prev) => ({
                                  ...prev,
                                  filters: prev.filters.map((item, i) =>
                                    i === index
                                      ? {
                                          ...item,
                                          op: value as EventFilterOp,
                                          value:
                                            value === 'exists'
                                              ? 'true'
                                              : item.op === 'exists'
                                                ? ''
                                                : item.value,
                                        }
                                      : item
                                  ),
                                }))
                              }
                            }}
                            value={row.op}
                          >
                            <SelectTrigger className='w-full'>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectGroup>
                                <SelectItem value='eq'>等于</SelectItem>
                                <SelectItem value='in'>属于（任一）</SelectItem>
                                <SelectItem value='exists'>存在该字段</SelectItem>
                              </SelectGroup>
                            </SelectContent>
                          </Select>
                          {row.op === 'exists' ? (
                            <Select
                              onValueChange={(value) =>
                                setEventState((prev) => ({
                                  ...prev,
                                  filters: prev.filters.map((item, i) =>
                                    i === index ? { ...item, value } : item
                                  ),
                                }))
                              }
                              value={row.value === 'false' ? 'false' : 'true'}
                            >
                              <SelectTrigger className='w-full'>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectGroup>
                                  <SelectItem value='true'>是（存在）</SelectItem>
                                  <SelectItem value='false'>否（不存在）</SelectItem>
                                </SelectGroup>
                              </SelectContent>
                            </Select>
                          ) : row.op === 'eq' && selectedField?.enumValues ? (
                            <Select
                              onValueChange={(value) =>
                                setEventState((prev) => ({
                                  ...prev,
                                  filters: prev.filters.map((item, i) =>
                                    i === index ? { ...item, value } : item
                                  ),
                                }))
                              }
                              value={row.value}
                            >
                              <SelectTrigger className='w-full'>
                                <SelectValue placeholder='选择匹配值' />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectGroup>
                                  {selectedField.enumValues.map((option) => (
                                    <SelectItem
                                      key={String(option)}
                                      value={String(option)}
                                    >
                                      {String(option)}
                                    </SelectItem>
                                  ))}
                                </SelectGroup>
                              </SelectContent>
                            </Select>
                          ) : row.op === 'eq' &&
                            selectedField?.type === 'boolean' ? (
                            <Select
                              onValueChange={(value) =>
                                setEventState((prev) => ({
                                  ...prev,
                                  filters: prev.filters.map((item, i) =>
                                    i === index ? { ...item, value } : item
                                  ),
                                }))
                              }
                              value={row.value === 'false' ? 'false' : 'true'}
                            >
                              <SelectTrigger className='w-full'>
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
                              aria-label={`过滤值 ${index + 1}`}
                              onChange={(event) =>
                                setEventState((prev) => ({
                                  ...prev,
                                  filters: prev.filters.map((item, i) =>
                                    i === index
                                      ? { ...item, value: event.target.value }
                                      : item
                                  ),
                                }))
                              }
                              placeholder={
                                row.op === 'in'
                                  ? '多个值用逗号分隔'
                                  : (selectedField?.placeholder ?? '请输入匹配值')
                              }
                              value={row.value}
                            />
                          )}
                          <Button
                            aria-label={`删除过滤条件 ${index + 1}`}
                            className='size-8'
                            onClick={() =>
                              setEventState((prev) => ({
                                ...prev,
                                filters: prev.filters.filter((_, i) => i !== index),
                              }))
                            }
                            size='icon'
                            type='button'
                            variant='ghost'
                          >
                            <Trash2 className='size-3.5' />
                          </Button>
                        </div>
                        {selectedField?.description && (
                          <p className='text-xs text-muted-foreground'>
                            {selectedField.label}：{selectedField.description}
                          </p>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })()}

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
                      : formType === 'event'
                        ? '每个字段可以填写固定值，或从事件载荷字段（如 approvalId、templateCode）中读取。'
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
                                {formType === 'event'
                                  ? '从事件载荷读取'
                                  : '从请求字段读取'}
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
