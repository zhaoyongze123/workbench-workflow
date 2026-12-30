import type { JsonValue, SchemaField } from '@workbench-workflow/contracts'

export type TriggerType = 'manual' | 'schedule' | 'webhook' | 'event'
export type ScheduleMode = 'daily' | 'weekdays' | 'weekly' | 'hourly' | 'custom'
export type MappingSource = 'payload' | 'literal' | 'unmapped'

export interface TriggerInputState {
  source: MappingSource
  /** payload 模式存请求字段路径；literal 模式存原始文本输入 */
  value: string
}

export interface ScheduleState {
  mode: ScheduleMode
  time: string
  weekday: string
  minute: string
  cron: string
  zoneId: string
}

export const SCHEDULE_MODE_OPTIONS: Array<{
  value: ScheduleMode
  label: string
}> = [
  { value: 'daily', label: '每天' },
  { value: 'weekdays', label: '工作日' },
  { value: 'weekly', label: '每周' },
  { value: 'hourly', label: '每小时' },
  { value: 'custom', label: '自定义' },
]

export const WEEKDAY_OPTIONS = [
  { value: '1', label: '周一' },
  { value: '2', label: '周二' },
  { value: '3', label: '周三' },
  { value: '4', label: '周四' },
  { value: '5', label: '周五' },
  { value: '6', label: '周六' },
  { value: '0', label: '周日' },
]

export const TIMEZONE_OPTIONS = [
  { value: 'Asia/Shanghai', label: '北京时间（Asia/Shanghai）' },
  { value: 'UTC', label: '协调世界时（UTC）' },
  { value: 'Asia/Tokyo', label: '东京（Asia/Tokyo）' },
  { value: 'Asia/Singapore', label: '新加坡（Asia/Singapore）' },
  { value: 'America/New_York', label: '纽约（America/New_York）' },
  { value: 'Europe/London', label: '伦敦（Europe/London）' },
]

const TIMEZONE_SHORT_LABEL: Record<string, string> = {
  'Asia/Shanghai': '北京时间',
  UTC: 'UTC',
  'Asia/Tokyo': '东京时间',
  'Asia/Singapore': '新加坡时间',
  'America/New_York': '纽约时间',
  'Europe/London': '伦敦时间',
}

export function timezoneLabel(zoneId: string): string {
  return TIMEZONE_SHORT_LABEL[zoneId] ?? zoneId
}

export function triggerTypeLabel(type: TriggerType | string): string {
  return type === 'manual'
    ? '手动触发'
    : type === 'schedule'
      ? '定时调度'
      : type === 'webhook'
        ? 'Webhook'
        : type === 'event'
          ? '平台事件'
          : type
}

export function triggerTypeDescription(type: TriggerType): string {
  if (type === 'schedule') {
    return '按设定的时间自动启动正式运行，无需人工操作。'
  }
  if (type === 'webhook') {
    return '外部系统通过 HTTP 请求调用该触发器，自动启动正式运行。'
  }
  if (type === 'event') {
    return '订阅 Workbench 事件中心业务事件，事件到达后自动启动正式运行。'
  }
  return '由你手动点击「触发一次」启动正式运行，适合联调和按需执行。'
}

export function defaultScheduleState(): ScheduleState {
  return {
    mode: 'daily',
    time: '09:00',
    weekday: '1',
    minute: '0',
    cron: '0 9 * * *',
    zoneId: 'Asia/Shanghai',
  }
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function parseTimeText(time: string): { hour: number; minute: number } | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim())
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null
  return { hour, minute }
}

function isIntegerText(text: string): boolean {
  return /^\d+$/.test(text.trim())
}

/** 将可视化定时设置转换为后端要求的 5 段 Cron 表达式 */
export function buildCron(state: ScheduleState): string {
  if (state.mode === 'custom') return state.cron.trim()
  if (state.mode === 'hourly') {
    const minute = isIntegerText(state.minute) ? Number(state.minute) : 0
    return `${minute} * * * *`
  }
  const time = parseTimeText(state.time) ?? { hour: 9, minute: 0 }
  const minute = time.minute
  const hour = time.hour
  if (state.mode === 'daily') return `${minute} ${hour} * * *`
  if (state.mode === 'weekdays') return `${minute} ${hour} * * 1-5`
  return `${minute} ${hour} * * ${state.weekday}`
}

export function validateScheduleState(state: ScheduleState): string | null {
  if (state.mode === 'custom') {
    if (!isCronExpression(state.cron)) {
      return '请填写正确的 Cron 表达式：需要 5 段，例如 0 9 * * 1-5'
    }
    return null
  }
  if (state.mode === 'hourly') {
    if (!isIntegerText(state.minute)) return '请填写 0 - 59 之间的分钟数'
    const minute = Number(state.minute)
    if (minute < 0 || minute > 59) return '请填写 0 - 59 之间的分钟数'
    return null
  }
  if (!parseTimeText(state.time)) return '请填写执行时间，例如 09:00'
  return null
}

export function isCronExpression(expression: string): boolean {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) return false
  return fields.every((field) => /^[0-9*/-]+$/.test(field))
}

/** 从已有 Cron 表达式还原可视化定时设置，无法识别时落入“自定义” */
export function parseScheduleState(
  config: Record<string, unknown>
): ScheduleState {
  const base = defaultScheduleState()
  const cronRaw = config.cronExpression
  const zoneRaw = config.zoneId
  const cron = typeof cronRaw === 'string' ? cronRaw : base.cron
  const zoneId = typeof zoneRaw === 'string' ? zoneRaw : base.zoneId
  const fields = cron.trim().split(/\s+/)
  if (fields.length !== 5) {
    return { ...base, cron, zoneId, mode: 'custom' }
  }
  const [min, hour, day, month, weekday] = fields
  if (
    isIntegerText(min) &&
    hour === '*' &&
    day === '*' &&
    month === '*' &&
    weekday === '*'
  ) {
    return {
      ...base,
      mode: 'hourly',
      minute: String(Number(min)),
      cron,
      zoneId,
    }
  }
  if (
    isIntegerText(min) &&
    isIntegerText(hour) &&
    day === '*' &&
    month === '*'
  ) {
    const time = `${pad2(Number(hour))}:${pad2(Number(min))}`
    if (weekday === '*') {
      return { ...base, mode: 'daily', time, cron, zoneId }
    }
    if (weekday === '1-5') {
      return { ...base, mode: 'weekdays', time, cron, zoneId }
    }
    if (/^[0-6]$/.test(weekday)) {
      return {
        ...base,
        mode: 'weekly',
        time,
        weekday,
        cron,
        zoneId,
      }
    }
  }
  return { ...base, mode: 'custom', cron, zoneId }
}

/** 把 Cron + 时区转成用户可读的一句话说明 */
export function describeSchedule(cron: string, zoneId: string): string {
  const state = parseScheduleState({ cronExpression: cron, zoneId })
  const zone = timezoneLabel(zoneId)
  let summary: string
  if (state.mode === 'custom') {
    summary = `按自定义 Cron 表达式 ${cron.trim()}`
  } else if (state.mode === 'hourly') {
    summary = `每小时第 ${Number(state.minute)} 分钟`
  } else if (state.mode === 'daily') {
    summary = `每天 ${state.time}`
  } else if (state.mode === 'weekdays') {
    summary = `工作日（周一至周五）${state.time}`
  } else {
    const weekday =
      WEEKDAY_OPTIONS.find((item) => item.value === state.weekday)?.label ??
      `周${state.weekday}`
    summary = `每${weekday} ${state.time}`
  }
  return `${summary}（${zone}）`
}

function literalTextFromValue(
  field: SchemaField,
  value: JsonValue | undefined
): string {
  if (value === undefined || value === null) {
    if (field.type === 'boolean') return 'false'
    return ''
  }
  if (field.type === 'boolean') return value === true ? 'true' : 'false'
  if (field.type === 'object' || field.type === 'array') {
    return JSON.stringify(value, null, 2)
  }
  return String(value)
}

/** 新建触发器时按开始节点字段生成默认取值方式 */
export function initialInputStates(
  schema: SchemaField[],
  type: TriggerType
): Record<string, TriggerInputState> {
  const states: Record<string, TriggerInputState> = {}
  for (const field of schema) {
    if (type === 'schedule') {
      if (field.required || field.defaultValue !== undefined) {
        states[field.name] = {
          source: 'literal',
          value: literalTextFromValue(field, field.defaultValue),
        }
      } else {
        states[field.name] = { source: 'unmapped', value: '' }
      }
    } else if (field.required) {
      states[field.name] = { source: 'payload', value: field.name }
    } else {
      states[field.name] = { source: 'unmapped', value: '' }
    }
  }
  return states
}

/** 编辑已有触发器时，从配置还原每个开始输入字段的取值方式 */
export function statesFromTriggerConfig(
  schema: SchemaField[],
  type: TriggerType,
  config: Record<string, unknown>
): {
  states: Record<string, TriggerInputState>
  extraMapping: Record<string, JsonValue>
  extraStatic: Record<string, JsonValue>
} {
  const states: Record<string, TriggerInputState> = {}
  const schemaNames = new Set(schema.map((field) => field.name))
  const mappingRaw = config.inputMapping
  const mapping =
    mappingRaw !== null &&
    typeof mappingRaw === 'object' &&
    !Array.isArray(mappingRaw)
      ? (mappingRaw as Record<string, JsonValue>)
      : {}
  const staticRaw = config.staticInput
  const staticInput =
    staticRaw !== null &&
    typeof staticRaw === 'object' &&
    !Array.isArray(staticRaw)
      ? (staticRaw as Record<string, JsonValue>)
      : {}
  const extraMapping: Record<string, JsonValue> = {}
  const extraStatic: Record<string, JsonValue> = {}

  for (const [key, value] of Object.entries(mapping)) {
    if (!schemaNames.has(key)) extraMapping[key] = value
  }
  for (const [key, value] of Object.entries(staticInput)) {
    if (!schemaNames.has(key)) extraStatic[key] = value
  }

  for (const field of schema) {
    if (type === 'schedule') {
      if (field.name in staticInput) {
        states[field.name] = {
          source: 'literal',
          value: literalTextFromValue(field, staticInput[field.name]),
        }
      } else {
        states[field.name] = { source: 'unmapped', value: '' }
      }
      continue
    }
    const entry = mapping[field.name]
    if (
      entry !== null &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      'source' in entry
    ) {
      const source = (entry as { source: unknown }).source
      if (source === 'payload') {
        const path = (entry as { path?: unknown }).path
        states[field.name] = {
          source: 'payload',
          value: typeof path === 'string' ? path : field.name,
        }
        continue
      }
      if (source === 'literal') {
        states[field.name] = {
          source: 'literal',
          value: literalTextFromValue(
            field,
            (entry as { value?: JsonValue }).value
          ),
        }
        continue
      }
    }
    states[field.name] = { source: 'unmapped', value: '' }
  }
  return { states, extraMapping, extraStatic }
}

function formatInlineValue(value: unknown): string {
  if (typeof value === 'string') return value
  return JSON.stringify(value)
}

/** 触发器列表中展示可读的输入设置，不直接暴露原始 JSON */
export function describeTriggerInputs(trigger: {
  type: TriggerType
  config: Record<string, unknown>
}): string[] {
  const lines: string[] = []
  if (trigger.type === 'schedule') {
    const staticInput = trigger.config.staticInput
    if (
      staticInput &&
      typeof staticInput === 'object' &&
      !Array.isArray(staticInput)
    ) {
      for (const [key, value] of Object.entries(
        staticInput as Record<string, unknown>
      )) {
        lines.push(`${key} = ${formatInlineValue(value)}（固定值）`)
      }
    }
    if (lines.length === 0) lines.push('未设置固定输入')
    return lines
  }
  const mapping = trigger.config.inputMapping
  if (
    mapping &&
    typeof mapping === 'object' &&
    !Array.isArray(mapping)
  ) {
    for (const [key, entry] of Object.entries(
      mapping as Record<string, unknown>
    )) {
      if (entry && typeof entry === 'object' && 'source' in entry) {
        const record = entry as {
          source?: unknown
          path?: unknown
          value?: unknown
        }
        if (record.source === 'payload') {
          lines.push(`${key} ← 请求字段 ${String(record.path ?? '')}`)
          continue
        }
        if (record.source === 'literal') {
          lines.push(
            `${key} = ${formatInlineValue(record.value)}（固定值）`
          )
          continue
        }
      }
      lines.push(`${key} 已映射`)
    }
  }
  if (lines.length === 0) lines.push('请求内容直接作为工作流输入')
  return lines
}

/** 去掉触发记录原因中的错误码前缀，便于用户理解拒绝原因 */
export function readableTriggerReason(reason: string | null): string {
  if (!reason) return '未提供原因'
  const cleaned = reason.replace(/^[A-Z][A-Z0-9_]{2,}:\s*/, '').trim()
  return cleaned || reason
}

/** 触发器“触发一次”表单：根据触发器配置与开始节点定义，推导需要填写的请求字段 */
export function buildFireForm(
  trigger: {
    type: TriggerType
    config: Record<string, unknown>
  },
  schema: SchemaField[]
): {
  fields: SchemaField[]
  entries: Array<{ targetKey: string; path: string }>
} {
  if (trigger.type === 'schedule') return { fields: [], entries: [] }
  const mappingRaw = trigger.config.inputMapping
  const mapping =
    mappingRaw !== null &&
    typeof mappingRaw === 'object' &&
    !Array.isArray(mappingRaw)
      ? (mappingRaw as Record<string, JsonValue>)
      : undefined
  const schemaByName = new Map(schema.map((field) => [field.name, field]))
  if (mapping && Object.keys(mapping).length > 0) {
    const fields: SchemaField[] = []
    const entries: Array<{ targetKey: string; path: string }> = []
    for (const [targetKey, entry] of Object.entries(mapping)) {
      if (
        entry === null ||
        typeof entry !== 'object' ||
        Array.isArray(entry) ||
        (entry as { source?: unknown }).source !== 'payload'
      ) {
        continue
      }
      const base = schemaByName.get(targetKey)
      const rawPath = (entry as { path?: unknown }).path
      const path = typeof rawPath === 'string' ? rawPath : targetKey
      entries.push({ targetKey, path })
      fields.push({
        ...base,
        name: targetKey,
        type: base?.type ?? 'string',
        required: base?.required ?? true,
        description: base?.description
          ? `${base.description}（请求字段 ${path}）`
          : `请求字段 ${path}`,
      })
    }
    return { fields, entries }
  }
  return {
    fields: schema,
    entries: schema.map((field) => ({
      targetKey: field.name,
      path: field.name,
    })),
  }
}

/** 按点分路径写入请求内容，支持 inputMapping 使用 data.topic 这类嵌套路径 */
export function setNestedValue(
  target: Record<string, JsonValue>,
  path: string,
  value: JsonValue
): void {
  const segments = path.split('.').filter(Boolean)
  if (segments.length === 0) return
  let current = target
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index]
    const existing = current[segment]
    if (
      existing === null ||
      typeof existing !== 'object' ||
      Array.isArray(existing)
    ) {
      current[segment] = {}
    }
    current = current[segment] as Record<string, JsonValue>
  }
  current[segments[segments.length - 1]] = value
}
