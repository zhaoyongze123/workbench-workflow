import { useCallback, useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import {
  ChevronDown,
  Copy,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Power,
  RefreshCw,
  Trash2,
  Zap,
} from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import {
  Field,
  FieldDescription,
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
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { Main } from '@/components/layout/main'
import * as opsApi from '@/features/operations/api'
import { ConfirmDialog } from '@/features/operations/confirm-dialog'
import {
  formatDateTime,
  formatRelativeTime,
  sourceLabel,
} from '@/features/operations/run-status'
import * as workflowsApi from '@/features/workflows/api/workflows-api'

function defaultConfig(type: 'manual' | 'schedule' | 'webhook'): string {
  if (type === 'schedule') {
    return JSON.stringify(
      {
        cronExpression: '0 9 * * *',
        zoneId: 'Asia/Shanghai',
        staticInput: {},
      },
      null,
      2
    )
  }
  return JSON.stringify(
    {
      inputMapping: {
        topic: { source: 'payload', path: 'topic' },
      },
    },
    null,
    2
  )
}

function typeLabel(type: string): string {
  return type === 'manual'
    ? '手动触发'
    : type === 'schedule'
      ? '定时调度'
      : 'Webhook'
}

/** 触发器管理：CRUD、启停、立即触发、Webhook 入口与触发记录 */
export function TriggersPage() {
  const [workflows, setWorkflows] = useState<workflowsApi.WorkflowSummary[]>([])
  const [triggers, setTriggers] = useState<opsApi.TriggerView[]>([])
  const [records, setRecords] = useState<opsApi.TriggerRecordView[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [workflowFilter, setWorkflowFilter] = useState('all')
  const [deleteTarget, setDeleteTarget] = useState<opsApi.TriggerView | null>(
    null
  )

  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<opsApi.TriggerView | null>(null)
  const [formWorkflowId, setFormWorkflowId] = useState('')
  const [formName, setFormName] = useState('')
  const [formType, setFormType] = useState<'manual' | 'schedule' | 'webhook'>(
    'manual'
  )
  const [formConfig, setFormConfig] = useState(defaultConfig('manual'))
  const [formError, setFormError] = useState<string | null>(null)
  const [nameError, setNameError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const [fireTarget, setFireTarget] = useState<opsApi.TriggerView | null>(null)
  const [fireInput, setFireInput] = useState('{}')
  const [fireError, setFireError] = useState<string | null>(null)
  const [firing, setFiring] = useState(false)

  const load = useCallback(
    async (showLoading = true) => {
      if (showLoading) setLoading(true)
      try {
        const filterId = workflowFilter === 'all' ? undefined : workflowFilter
        const [workflowList, triggerList, recordList] = await Promise.all([
          workflowsApi.listWorkflows(),
          opsApi.listTriggers(filterId),
          opsApi.listTriggerRecords({ workflowId: filterId, limit: 50 }),
        ])
        setWorkflows(workflowList)
        setTriggers(triggerList)
        setRecords(recordList)
        setError(null)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (showLoading) setLoading(false)
      }
    },
    [workflowFilter]
  )

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  const openCreate = () => {
    setEditing(null)
    setFormWorkflowId(workflows[0]?.id ?? '')
    setFormName('')
    setFormType('manual')
    setFormConfig(defaultConfig('manual'))
    setFormError(null)
    setNameError(null)
    setDialogOpen(true)
  }

  const openEdit = (trigger: opsApi.TriggerView) => {
    setEditing(trigger)
    setFormWorkflowId(trigger.workflowId)
    setFormName(trigger.name)
    setFormType(trigger.type)
    setFormConfig(JSON.stringify(trigger.config, null, 2))
    setFormError(null)
    setNameError(null)
    setDialogOpen(true)
  }

  const submitForm = async () => {
    if (!formName.trim()) {
      setNameError('请填写触发器名称')
      return
    }
    setNameError(null)
    let config: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(formConfig || '{}')
      if (
        parsed === null ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed)
      ) {
        throw new Error('配置必须是 JSON 对象')
      }
      config = parsed as Record<string, unknown>
    } catch (err) {
      setFormError(
        `配置 JSON 解析失败：${err instanceof Error ? err.message : String(err)}`
      )
      return
    }
    if (!editing && !formWorkflowId) {
      setFormError('请选择工作流')
      return
    }
    setSaving(true)
    setFormError(null)
    try {
      if (editing) {
        await opsApi.updateTrigger(editing.id, {
          name: formName.trim(),
          config,
        })
        toast.success('触发器已更新')
      } else {
        await opsApi.createTrigger(formWorkflowId, {
          name: formName.trim(),
          type: formType,
          config,
          enabled: true,
        })
        toast.success('触发器已创建')
      }
      setDialogOpen(false)
      await load(false)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const toggleTrigger = async (trigger: opsApi.TriggerView) => {
    try {
      await opsApi.setTriggerEnabled(trigger.id, !trigger.enabled)
      toast.success(trigger.enabled ? '触发器已停用' : '触发器已启用')
      await load(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  const removeTrigger = async (trigger: opsApi.TriggerView) => {
    try {
      await opsApi.deleteTrigger(trigger.id)
      toast.success('触发器已删除')
      setDeleteTarget(null)
      await load(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  const submitFire = async () => {
    if (!fireTarget) return
    let input: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(fireInput || '{}')
      if (
        parsed === null ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed)
      ) {
        throw new Error('触发输入必须是 JSON 对象')
      }
      input = parsed as Record<string, unknown>
    } catch (err) {
      setFireError(
        `输入 JSON 解析失败：${err instanceof Error ? err.message : String(err)}`
      )
      return
    }
    setFiring(true)
    setFireError(null)
    try {
      const result = await opsApi.fireTrigger(fireTarget.id, input)
      toast.success(`已触发运行，Run：${result.runId.slice(0, 8)}`)
      setFireTarget(null)
      await load(false)
    } catch (err) {
      setFireError(err instanceof Error ? err.message : String(err))
      await load(false)
    } finally {
      setFiring(false)
    }
  }

  const copyText = (text: string, label: string) => {
    void navigator.clipboard
      .writeText(text)
      .then(() => toast.success(`${label}已复制`))
      .catch(() => toast.error('复制失败'))
  }

  return (
    <Main>
      <div className='mb-6 flex flex-wrap items-start justify-between gap-3'>
        <div className='flex flex-col gap-1'>
          <h1 className='text-2xl font-bold tracking-tight'>触发器</h1>
          <p className='text-sm text-muted-foreground'>
            管理手动、定时（cron + 时区）与 Webhook
            触发器；每次触发都写入触发记录并走真实运行校验
          </p>
        </div>
        <div className='flex flex-wrap items-center gap-2'>
          <Select onValueChange={setWorkflowFilter} value={workflowFilter}>
            <SelectTrigger className='w-48'>
              <SelectValue placeholder='全部工作流' />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value='all'>全部工作流</SelectItem>
                {workflows.map((workflow) => (
                  <SelectItem key={workflow.id} value={workflow.id}>
                    {workflow.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <Button
            disabled={loading}
            onClick={() => void load()}
            size='sm'
            variant='outline'
          >
            {loading ? (
              <Spinner data-icon='inline-start' />
            ) : (
              <RefreshCw data-icon='inline-start' />
            )}
            刷新
          </Button>
          <Button
            disabled={workflows.length === 0}
            onClick={openCreate}
            size='sm'
          >
            <Plus data-icon='inline-start' />
            新建触发器
          </Button>
        </div>
      </div>

      {error && (
        <Alert className='mb-4' variant='destructive'>
          <AlertTitle>加载触发器失败</AlertTitle>
          <AlertDescription className='flex flex-col items-start gap-2'>
            <span>{error}</span>
            <Button onClick={() => void load()} size='sm' variant='outline'>
              重试
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <Tabs defaultValue='triggers'>
        <TabsList className='mb-4'>
          <TabsTrigger value='triggers'>
            触发器（{triggers.length}）
          </TabsTrigger>
          <TabsTrigger value='records'>
            触发记录（{records.length}）
          </TabsTrigger>
        </TabsList>

        <TabsContent value='triggers'>
          <Card>
            <CardHeader>
              <CardTitle>触发器列表</CardTitle>
              <CardDescription>
                手动触发与 Webhook 按输入映射生成工作流输入；定时触发每 20
                秒扫描一次到期任务
              </CardDescription>
            </CardHeader>
            <CardContent>
              {loading && triggers.length === 0 ? (
                <div className='flex flex-col gap-3'>
                  <Skeleton className='h-14 w-full' />
                  <Skeleton className='h-14 w-full' />
                </div>
              ) : triggers.length === 0 ? (
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant='icon'>
                      <Zap />
                    </EmptyMedia>
                    <EmptyTitle>暂无触发器</EmptyTitle>
                    <EmptyDescription>
                      为已发布工作流创建手动、定时或 Webhook 触发器
                    </EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button
                      disabled={workflows.length === 0}
                      onClick={openCreate}
                      size='sm'
                      variant='outline'
                    >
                      新建触发器
                    </Button>
                  </EmptyContent>
                </Empty>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>名称 / 工作流</TableHead>
                      <TableHead>类型</TableHead>
                      <TableHead>配置摘要</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead className='text-right'>操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {triggers.map((trigger) => (
                      <TableRow data-testid='trigger-row' key={trigger.id}>
                        <TableCell>
                          <div className='flex flex-col gap-1'>
                            <span className='font-medium'>{trigger.name}</span>
                            <Link
                              className='text-xs text-muted-foreground hover:underline'
                              params={{ workflowId: trigger.workflowId }}
                              to='/workflows/$workflowId'
                            >
                              {trigger.workflowName ?? trigger.workflowId}
                            </Link>
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge variant='outline'>
                            {typeLabel(trigger.type)}
                          </Badge>
                        </TableCell>
                        <TableCell className='max-w-72 text-xs'>
                          {trigger.type === 'schedule' ? (
                            <span className='font-mono'>
                              {String(trigger.config.cronExpression ?? '')} ·{' '}
                              {String(trigger.config.zoneId ?? 'UTC')}
                            </span>
                          ) : trigger.type === 'webhook' ? (
                            <div className='flex flex-wrap items-center gap-1.5'>
                              <span className='font-mono break-all'>
                                POST /api/webhooks/{trigger.id}
                              </span>
                              <Button
                                onClick={() =>
                                  copyText(
                                    `${window.location.origin}/api/webhooks/${trigger.id}`,
                                    'Webhook 地址'
                                  )
                                }
                                size='sm'
                                variant='ghost'
                              >
                                <Copy data-icon='inline-start' />
                                复制地址
                              </Button>
                            </div>
                          ) : (
                            '按输入映射触发'
                          )}
                          <Collapsible>
                            <CollapsibleTrigger asChild>
                              <Button
                                className='mt-1 h-auto px-0'
                                size='sm'
                                variant='link'
                              >
                                <ChevronDown data-icon='inline-start' />
                                查看完整配置
                              </Button>
                            </CollapsibleTrigger>
                            <CollapsibleContent>
                              <pre className='mt-1 max-h-32 overflow-auto rounded bg-muted/50 p-2 font-mono text-xs'>
                                {JSON.stringify(trigger.config, null, 2)}
                              </pre>
                            </CollapsibleContent>
                          </Collapsible>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={trigger.enabled ? 'default' : 'secondary'}
                          >
                            {trigger.enabled ? '已启用' : '已停用'}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <div className='flex flex-wrap items-center justify-end gap-1.5'>
                            <Button
                              onClick={() => {
                                setFireTarget(trigger)
                                setFireInput('{}')
                                setFireError(null)
                              }}
                              size='sm'
                              variant='outline'
                            >
                              <Play data-icon='inline-start' />
                              触发一次
                            </Button>
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  aria-label={`${trigger.name} 更多操作`}
                                  size='icon'
                                  variant='ghost'
                                >
                                  <MoreHorizontal />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align='end'>
                                <DropdownMenuGroup>
                                  <DropdownMenuItem
                                    onSelect={() => void toggleTrigger(trigger)}
                                  >
                                    <Power />
                                    {trigger.enabled ? '停用' : '启用'}
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    onSelect={() => openEdit(trigger)}
                                  >
                                    <Pencil />
                                    编辑
                                  </DropdownMenuItem>
                                </DropdownMenuGroup>
                                <DropdownMenuSeparator />
                                <DropdownMenuGroup>
                                  <DropdownMenuItem
                                    onSelect={() => setDeleteTarget(trigger)}
                                    variant='destructive'
                                  >
                                    <Trash2 />
                                    删除
                                  </DropdownMenuItem>
                                </DropdownMenuGroup>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value='records'>
          <Card>
            <CardHeader>
              <CardTitle>触发记录</CardTitle>
              <CardDescription>
                记录手动运行、触发器、Webhook、定时调度、重跑与能力调用的受理/拒绝原因
              </CardDescription>
            </CardHeader>
            <CardContent>
              {records.length === 0 ? (
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant='icon'>
                      <Zap />
                    </EmptyMedia>
                    <EmptyTitle>暂无触发记录</EmptyTitle>
                    <EmptyDescription>
                      手动运行或触发一次后会在此记录受理与拒绝结果
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>时间</TableHead>
                      <TableHead>工作流 / 触发器</TableHead>
                      <TableHead>来源</TableHead>
                      <TableHead>结果</TableHead>
                      <TableHead>原因 / Run</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {records.map((record) => (
                      <TableRow key={record.id}>
                        <TableCell className='text-xs'>
                          <div>{formatDateTime(record.createdAt)}</div>
                          <div className='text-muted-foreground'>
                            {formatRelativeTime(record.createdAt)}
                          </div>
                        </TableCell>
                        <TableCell className='text-xs'>
                          <div>{record.workflowName ?? record.workflowId}</div>
                          <div className='text-muted-foreground'>
                            {record.triggerName ?? '—'}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge variant='outline'>
                            {sourceLabel(record.source)}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              record.status === 'accepted'
                                ? 'default'
                                : 'destructive'
                            }
                          >
                            {record.status === 'accepted' ? '已受理' : '已拒绝'}
                          </Badge>
                        </TableCell>
                        <TableCell className='max-w-md text-xs'>
                          {record.runId ? (
                            <span className='font-mono'>
                              Run {record.runId.slice(0, 8)}
                            </span>
                          ) : (
                            <span className='whitespace-pre-wrap text-destructive'>
                              {record.reason ?? '—'}
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <Dialog onOpenChange={setDialogOpen} open={dialogOpen}>
        <DialogContent className='max-h-[85vh] overflow-y-auto sm:max-w-lg'>
          <DialogHeader>
            <DialogTitle>{editing ? '编辑触发器' : '新建触发器'}</DialogTitle>
            <DialogDescription>
              基础信息已预填默认配置，可按需展开高级配置调整
              cron、时区或输入映射
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor='trigger-workflow'>工作流</FieldLabel>
              <Select
                disabled={editing !== null}
                onValueChange={setFormWorkflowId}
                value={formWorkflowId}
              >
                <SelectTrigger className='w-full' id='trigger-workflow'>
                  <SelectValue placeholder='请选择工作流' />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {workflows.map((workflow) => (
                      <SelectItem key={workflow.id} value={workflow.id}>
                        {workflow.name}
                        {workflow.publishedVersion !== null
                          ? `（v${workflow.publishedVersion}）`
                          : '（未发布）'}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field data-invalid={nameError !== null || undefined}>
              <FieldLabel htmlFor='trigger-name'>名称</FieldLabel>
              <Input
                aria-invalid={nameError !== null || undefined}
                id='trigger-name'
                onChange={(event) => setFormName(event.target.value)}
                placeholder='例如：每日生成日报'
                value={formName}
              />
              {nameError && <FieldError>{nameError}</FieldError>}
            </Field>
            <Field>
              <FieldLabel htmlFor='trigger-type'>类型</FieldLabel>
              <Select
                disabled={editing !== null}
                onValueChange={(value) => {
                  const next = value as 'manual' | 'schedule' | 'webhook'
                  setFormType(next)
                  setFormConfig(defaultConfig(next))
                }}
                value={formType}
              >
                <SelectTrigger className='w-full' id='trigger-type'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value='manual'>手动触发</SelectItem>
                    <SelectItem value='schedule'>定时调度</SelectItem>
                    <SelectItem value='webhook'>Webhook</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>
                {formType === 'schedule'
                  ? '每 20 秒扫描一次到期计划，按 cron 与时区触发正式运行'
                  : formType === 'webhook'
                    ? '通过 POST /api/webhooks/{id} 接收输入，支持可选密钥校验'
                    : '在触发器列表中手动触发一次，可用于联调输入映射'}
              </FieldDescription>
            </Field>
          </FieldGroup>
          <Collapsible>
            <CollapsibleTrigger asChild>
              <Button size='sm' type='button' variant='outline'>
                <ChevronDown data-icon='inline-start' />
                高级配置（JSON）
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <Field className='mt-3'>
                <FieldLabel htmlFor='trigger-config'>配置 JSON</FieldLabel>
                <Textarea
                  className='min-h-36 font-mono text-xs'
                  id='trigger-config'
                  onChange={(event) => setFormConfig(event.target.value)}
                  value={formConfig}
                />
                <FieldDescription>
                  inputMapping 值支持{' '}
                  {'{ "source": "payload", "path": "字段路径" }'} 或{' '}
                  {'{ "source": "literal", "value": 任意 JSON }'}
                  ；映射目标字段必须在开始节点输入 Schema 中声明。
                </FieldDescription>
              </Field>
            </CollapsibleContent>
          </Collapsible>
          {formError && (
            <Alert variant='destructive'>
              <AlertTitle>保存触发器失败</AlertTitle>
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              disabled={saving}
              onClick={() => setDialogOpen(false)}
              variant='outline'
            >
              取消
            </Button>
            <Button disabled={saving} onClick={() => void submitForm()}>
              {saving && <Spinner data-icon='inline-start' />}
              {editing ? '保存修改' : '创建触发器'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        onOpenChange={(open) => {
          if (!open && !firing) setFireTarget(null)
        }}
        open={fireTarget !== null}
      >
        <DialogContent className='sm:max-w-md'>
          <DialogHeader>
            <DialogTitle>触发一次：{fireTarget?.name}</DialogTitle>
            <DialogDescription>
              触发器类型：{fireTarget ? typeLabel(fireTarget.type) : ''}
              ；输入将按触发器 inputMapping 映射后校验并启动正式运行
            </DialogDescription>
          </DialogHeader>
          <Field data-invalid={fireError !== null || undefined}>
            <FieldLabel htmlFor='trigger-fire-input'>触发输入 JSON</FieldLabel>
            <Textarea
              aria-invalid={fireError !== null || undefined}
              className='min-h-28 font-mono text-xs'
              id='trigger-fire-input'
              onChange={(event) => setFireInput(event.target.value)}
              value={fireInput}
            />
            {fireError && <FieldError>{fireError}</FieldError>}
          </Field>
          <DialogFooter>
            <Button
              disabled={firing}
              onClick={() => setFireTarget(null)}
              variant='outline'
            >
              取消
            </Button>
            <Button disabled={firing} onClick={() => void submitFire()}>
              {firing && <Spinner data-icon='inline-start' />}
              触发运行
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        confirmLabel='删除触发器'
        description='删除后该触发器将不再接受手动、Webhook 或定时触发；历史触发记录会保留。'
        onConfirm={async () => {
          if (deleteTarget) await removeTrigger(deleteTarget)
        }}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
        open={deleteTarget !== null}
        title={`确认删除触发器「${deleteTarget?.name ?? ''}」？`}
      />
    </Main>
  )
}
