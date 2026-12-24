import { useCallback, useEffect, useMemo, useState } from 'react'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import {
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Workflow as WorkflowIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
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
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from '@/components/ui/input-group'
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
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Main } from '@/components/layout/main'
import { formatRelativeTime } from '@/features/operations/run-status'
import * as api from '@/features/workflows/api/workflows-api'
import { buildSkeletonDraft } from '@/features/workflows/default-skeleton'

export const Route = createFileRoute('/_authenticated/workflows/')({
  component: WorkflowsListPage,
})

type StatusFilter = 'all' | 'published' | 'unpublished' | 'disabled'

/** 工作流列表：搜索/状态筛选 + 下一步提示 + 编辑/运行设置/查看运行 */
function WorkflowsListPage() {
  const navigate = useNavigate()
  const [workflows, setWorkflows] = useState<api.WorkflowSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [keyword, setKeyword] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [createOpen, setCreateOpen] = useState(false)
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [savingId, setSavingId] = useState<string | null>(null)
  const [settingsTarget, setSettingsTarget] =
    useState<api.WorkflowSummary | null>(null)
  const [settingsEnabled, setSettingsEnabled] = useState(true)
  const [settingsPolicy, setSettingsPolicy] = useState<'allow' | 'reject'>(
    'allow'
  )

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setWorkflows(await api.listWorkflows())
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  const filteredWorkflows = useMemo(() => {
    const query = keyword.trim().toLowerCase()
    return workflows.filter((workflow) => {
      if (query && !workflow.name.toLowerCase().includes(query)) return false
      if (statusFilter === 'published' && workflow.publishedVersion === null) {
        return false
      }
      if (
        statusFilter === 'unpublished' &&
        workflow.publishedVersion !== null
      ) {
        return false
      }
      if (statusFilter === 'disabled' && workflow.enabled) return false
      return true
    })
  }, [keyword, statusFilter, workflows])

  const hasFilter = keyword.trim().length > 0 || statusFilter !== 'all'

  const clearFilters = () => {
    setKeyword('')
    setStatusFilter('all')
  }

  const openCreate = () => {
    setName('')
    setCreateOpen(true)
  }

  const handleCreate = async () => {
    const trimmed = name.trim()
    if (!trimmed) {
      toast.error('请填写工作流名称')
      return
    }
    setCreating(true)
    try {
      const created = await api.createWorkflow({
        name: trimmed,
        ...buildSkeletonDraft(),
      })
      toast.success('工作流已创建，进入编辑器继续配置')
      setCreateOpen(false)
      await navigate({
        to: '/workflows/$workflowId',
        params: { workflowId: created.id },
      })
    } catch (err) {
      toast.error(
        `创建失败：${err instanceof Error ? err.message : String(err)}`
      )
    } finally {
      setCreating(false)
    }
  }

  const openSettings = (workflow: api.WorkflowSummary) => {
    setSettingsTarget(workflow)
    setSettingsEnabled(workflow.enabled)
    setSettingsPolicy(workflow.concurrencyPolicy)
  }

  const saveSettings = async () => {
    if (!settingsTarget) return
    setSavingId(settingsTarget.id)
    try {
      const updated = await api.updateWorkflowSettings(settingsTarget.id, {
        enabled: settingsEnabled,
        concurrencyPolicy: settingsPolicy,
      })
      setWorkflows((prev) =>
        prev.map((item) =>
          item.id === settingsTarget.id
            ? {
                ...item,
                enabled: updated.enabled,
                concurrencyPolicy: updated.concurrencyPolicy,
                updatedAt: updated.updatedAt,
              }
            : item
        )
      )
      toast.success('运行设置已更新')
      setSettingsTarget(null)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setSavingId(null)
    }
  }

  return (
    <Main>
      <div className='mb-6 flex flex-wrap items-start justify-between gap-3'>
        <div className='flex flex-col gap-1'>
          <h1 className='text-2xl font-bold tracking-tight'>工作流</h1>
          <p className='text-sm text-muted-foreground'>
            创建、编排并发布自动化流程；发布后才能正式运行、配置触发器和对外调用
          </p>
        </div>
        <div className='flex items-center gap-2'>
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
          <Button onClick={openCreate} size='sm'>
            <Plus data-icon='inline-start' />
            新建工作流
          </Button>
        </div>
      </div>

      {error && (
        <Alert className='mb-4' variant='destructive'>
          <AlertTitle>加载工作流失败</AlertTitle>
          <AlertDescription className='flex flex-col items-start gap-2'>
            <span>{error}</span>
            <Button onClick={() => void load()} size='sm' variant='outline'>
              重试
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {loading && workflows.length === 0 ? (
        <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-3'>
          <Skeleton className='h-56 w-full' />
          <Skeleton className='h-56 w-full' />
          <Skeleton className='h-56 w-full' />
        </div>
      ) : workflows.length === 0 ? (
        <Empty className='border'>
          <EmptyHeader>
            <EmptyMedia variant='icon'>
              <WorkflowIcon />
            </EmptyMedia>
            <EmptyTitle>还没有工作流</EmptyTitle>
            <EmptyDescription>
              新建工作流会生成「开始 → Agent A → Agent B → 结束」骨架，进入编辑器后可继续调整节点、连线与输入输出。
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={openCreate} size='sm'>
              <Plus data-icon='inline-start' />
              新建工作流
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <>
          <div className='mb-4 flex flex-wrap items-center gap-3'>
            <InputGroup className='w-full sm:w-72'>
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                onChange={(event) => setKeyword(event.target.value)}
                placeholder='搜索工作流名称'
                value={keyword}
              />
            </InputGroup>
            <ToggleGroup
              onValueChange={(value) => {
                if (
                  value === 'all' ||
                  value === 'published' ||
                  value === 'unpublished' ||
                  value === 'disabled'
                ) {
                  setStatusFilter(value)
                }
              }}
              type='single'
              value={statusFilter}
              variant='outline'
            >
              <ToggleGroupItem value='all'>全部</ToggleGroupItem>
              <ToggleGroupItem value='published'>已发布</ToggleGroupItem>
              <ToggleGroupItem value='unpublished'>未发布</ToggleGroupItem>
              <ToggleGroupItem value='disabled'>已停用</ToggleGroupItem>
            </ToggleGroup>
            {hasFilter && (
              <Button
                className='ml-auto'
                onClick={clearFilters}
                size='sm'
                variant='ghost'
              >
                清除筛选
              </Button>
            )}
          </div>

          {filteredWorkflows.length === 0 ? (
            <Empty className='border'>
              <EmptyHeader>
                <EmptyMedia variant='icon'>
                  <Search />
                </EmptyMedia>
                <EmptyTitle>没有符合条件的工作流</EmptyTitle>
                <EmptyDescription>
                  换个关键词，或清除筛选查看全部工作流。
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button onClick={clearFilters} size='sm' variant='outline'>
                  清除筛选
                </Button>
              </EmptyContent>
            </Empty>
          ) : (
            <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-3'>
              {filteredWorkflows.map((workflow) => {
                const published = workflow.publishedVersion !== null
                return (
                  <Card key={workflow.id}>
                    <CardHeader>
                      <CardTitle className='line-clamp-1 text-base'>
                        <Link
                          className='hover:underline'
                          params={{ workflowId: workflow.id }}
                          to='/workflows/$workflowId'
                        >
                          {workflow.name}
                        </Link>
                      </CardTitle>
                      <CardDescription className='text-xs'>
                        最近更新于 {formatRelativeTime(workflow.updatedAt)}
                      </CardDescription>
                    </CardHeader>
                    <CardContent className='flex flex-col gap-3 text-xs'>
                      <div className='flex flex-wrap gap-1.5'>
                        {published ? (
                          <Badge>已发布 v{workflow.publishedVersion}</Badge>
                        ) : (
                          <Badge variant='secondary'>未发布</Badge>
                        )}
                        <Badge variant={workflow.enabled ? 'default' : 'outline'}>
                          {workflow.enabled ? '已启用' : '已停用'}
                        </Badge>
                        <Badge variant='outline'>
                          并发：
                          {workflow.concurrencyPolicy === 'reject'
                            ? '拒绝'
                            : '允许'}
                        </Badge>
                      </div>
                      <p className='text-muted-foreground'>
                        {!published
                          ? '发布后才能正式运行、配置触发器和对外调用。'
                          : !workflow.enabled
                            ? '当前已停用，正式运行和触发请求会被拒绝。'
                            : '可手动运行、配置触发器，或开放给其他系统调用。'}
                      </p>
                    </CardContent>
                    <CardFooter className='flex flex-wrap gap-2'>
                      <Button size='sm' asChild>
                        <Link
                          params={{ workflowId: workflow.id }}
                          to='/workflows/$workflowId'
                        >
                          {published ? '编辑流程' : '继续编辑'}
                        </Link>
                      </Button>
                      <Button
                        aria-label={`${workflow.name} 运行设置`}
                        onClick={() => openSettings(workflow)}
                        size='sm'
                        variant='outline'
                      >
                        <Settings2 data-icon='inline-start' />
                        运行设置
                      </Button>
                      <Button size='sm' variant='ghost' asChild>
                        <Link
                          search={{ workflowId: workflow.id }}
                          to='/executions'
                        >
                          查看运行
                        </Link>
                      </Button>
                    </CardFooter>
                  </Card>
                )
              })}
            </div>
          )}
        </>
      )}

      <Dialog onOpenChange={setCreateOpen} open={createOpen}>
        <DialogContent className='sm:max-w-md'>
          <DialogHeader>
            <DialogTitle>新建工作流</DialogTitle>
            <DialogDescription>
              创建后进入编辑器，系统会预置「开始 → Agent A → Agent B → 结束」骨架，可继续调整节点与连线。
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor='new-workflow-name'>工作流名称</FieldLabel>
              <Input
                autoFocus
                id='new-workflow-name'
                onChange={(event) => setName(event.target.value)}
                onFocus={(event) => event.currentTarget.select()}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !creating) {
                    void handleCreate()
                  }
                }}
                placeholder='例如：每日日报生成'
                value={name}
              />
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button
              disabled={creating}
              onClick={() => setCreateOpen(false)}
              variant='outline'
            >
              取消
            </Button>
            <Button disabled={creating} onClick={() => void handleCreate()}>
              {creating && <Spinner data-icon='inline-start' />}
              创建并进入编辑
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        onOpenChange={(open) => {
          if (!open) setSettingsTarget(null)
        }}
        open={settingsTarget !== null}
      >
        <DialogContent className='sm:max-w-md'>
          <DialogHeader>
            <DialogTitle>运行设置</DialogTitle>
            <DialogDescription>
              {settingsTarget?.name} · 只影响正式运行是否被接收，不影响草稿测试
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field orientation='horizontal'>
              <Switch
                checked={settingsEnabled}
                disabled={savingId !== null}
                id='workflow-enabled'
                onCheckedChange={setSettingsEnabled}
              />
              <FieldContent>
                <FieldLabel htmlFor='workflow-enabled'>
                  允许正式运行
                </FieldLabel>
                <FieldDescription>
                  关闭后，手动运行、触发器和外部调用都会被拒绝，并记录原因
                </FieldDescription>
              </FieldContent>
            </Field>
            <Field>
              <FieldLabel htmlFor='workflow-concurrency'>并发策略</FieldLabel>
              <Select
                disabled={savingId !== null}
                onValueChange={(value) =>
                  setSettingsPolicy(value as 'allow' | 'reject')
                }
                value={settingsPolicy}
              >
                <SelectTrigger className='w-full' id='workflow-concurrency'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value='allow'>允许并发</SelectItem>
                    <SelectItem value='reject'>拒绝并发</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>
                选择拒绝时，如果该工作流已有运行中的实例，新的正式运行会被拒绝
              </FieldDescription>
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button
              disabled={savingId !== null}
              onClick={() => setSettingsTarget(null)}
              variant='outline'
            >
              取消
            </Button>
            <Button
              disabled={savingId !== null}
              onClick={() => void saveSettings()}
            >
              {savingId !== null && <Spinner data-icon='inline-start' />}
              保存设置
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Main>
  )
}
