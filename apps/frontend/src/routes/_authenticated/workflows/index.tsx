import { useCallback, useEffect, useState } from 'react'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import {
  Plus,
  RefreshCw,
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
import { Main } from '@/components/layout/main'
import * as api from '@/features/workflows/api/workflows-api'
import { buildSkeletonDraft } from '@/features/workflows/default-skeleton'

export const Route = createFileRoute('/_authenticated/workflows/')({
  component: WorkflowsListPage,
})

function WorkflowsListPage() {
  const navigate = useNavigate()
  const [workflows, setWorkflows] = useState<api.WorkflowSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [name, setName] = useState('未命名工作流')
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

  const handleCreate = async () => {
    const trimmed = name.trim()
    if (!trimmed) {
      toast.error('工作流名称不能为空')
      return
    }
    setCreating(true)
    try {
      const created = await api.createWorkflow({
        name: trimmed,
        ...buildSkeletonDraft(),
      })
      toast.success('工作流草稿已创建')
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
            管理 Workbench 工作流草稿、Conductor 发布版本、启停与并发策略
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
          <Button onClick={() => setCreateOpen(true)} size='sm'>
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
          <Skeleton className='h-52 w-full' />
          <Skeleton className='h-52 w-full' />
          <Skeleton className='h-52 w-full' />
        </div>
      ) : workflows.length === 0 ? (
        <Empty className='border'>
          <EmptyHeader>
            <EmptyMedia variant='icon'>
              <WorkflowIcon />
            </EmptyMedia>
            <EmptyTitle>还没有工作流</EmptyTitle>
            <EmptyDescription>
              新建工作流将创建包含 开始 → Agent A → Agent B → 结束
              的可编辑草稿骨架。
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={() => setCreateOpen(true)} size='sm'>
              <Plus data-icon='inline-start' />
              新建工作流
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-3'>
          {workflows.map((workflow) => (
            <Card key={workflow.id}>
              <CardHeader>
                <div className='flex items-start justify-between gap-2'>
                  <CardTitle className='line-clamp-1 text-base'>
                    <Link
                      className='hover:underline'
                      params={{ workflowId: workflow.id }}
                      to='/workflows/$workflowId'
                    >
                      {workflow.name}
                    </Link>
                  </CardTitle>
                  <Button
                    aria-label={`${workflow.name} 运行设置`}
                    onClick={() => openSettings(workflow)}
                    size='icon'
                    variant='ghost'
                  >
                    <Settings2 />
                  </Button>
                </div>
                <CardDescription className='truncate font-mono text-xs'>
                  {workflow.id}
                </CardDescription>
              </CardHeader>
              <CardContent className='flex flex-col gap-3 text-xs'>
                <div className='flex flex-wrap gap-1.5'>
                  {workflow.publishedVersion !== null ? (
                    <Badge>已发布 v{workflow.publishedVersion}</Badge>
                  ) : (
                    <Badge variant='secondary'>未发布</Badge>
                  )}
                  <Badge variant={workflow.enabled ? 'default' : 'outline'}>
                    {workflow.enabled ? '已启用' : '已停用'}
                  </Badge>
                  <Badge variant='outline'>
                    并发：
                    {workflow.concurrencyPolicy === 'reject' ? '拒绝' : '允许'}
                  </Badge>
                </div>
                <div className='flex items-center justify-between text-muted-foreground'>
                  <span>草稿 revision {workflow.draftRevision}</span>
                  <span>
                    {new Date(workflow.updatedAt).toLocaleString('zh-CN')}
                  </span>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Dialog onOpenChange={setCreateOpen} open={createOpen}>
        <DialogContent className='sm:max-w-md'>
          <DialogHeader>
            <DialogTitle>新建工作流</DialogTitle>
            <DialogDescription>
              创建后可继续编辑节点配置、保存草稿并发布到 Conductor。
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor='new-workflow-name'>工作流名称</FieldLabel>
              <Input
                id='new-workflow-name'
                onChange={(event) => setName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !creating) {
                    void handleCreate()
                  }
                }}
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
              创建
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
              {settingsTarget?.name} · 仅影响正式运行的受理，不影响草稿测试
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
                <FieldLabel htmlFor='workflow-enabled'>接收正式运行</FieldLabel>
                <FieldDescription>
                  停用后手动、触发器与能力调用的运行请求将被拒绝，并写入触发记录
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
                选择拒绝时，已有运行中的实例会阻止新的正式运行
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
