import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { Plus, RefreshCw, WorkflowIcon } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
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

  return (
    <Main>
      <div className='mb-6 flex flex-wrap items-start justify-between gap-3'>
        <div>
          <h1 className='text-2xl font-bold tracking-tight'>工作流</h1>
          <p className='text-muted-foreground mt-1 text-sm'>
            管理 Workbench 工作流草稿与 Conductor 发布版本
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
              <Spinner className='size-3.5' />
            ) : (
              <RefreshCw className='size-3.5' />
            )}
            刷新
          </Button>
          <Button onClick={() => setCreateOpen(true)} size='sm'>
            <Plus className='size-4' />
            新建工作流
          </Button>
        </div>
      </div>

      {error && (
        <div className='border-destructive/30 bg-destructive/5 mb-4 rounded-md border p-3 text-sm'>
          <p className='text-destructive'>加载失败：{error}</p>
          <Button
            className='mt-2'
            onClick={() => void load()}
            size='sm'
            variant='outline'
          >
            重试
          </Button>
        </div>
      )}

      {loading && workflows.length === 0 ? (
        <div className='text-muted-foreground flex items-center justify-center py-16 text-sm'>
          <Spinner className='mr-2' />
          正在加载工作流…
        </div>
      ) : workflows.length === 0 ? (
        <div className='flex flex-col items-center justify-center rounded-lg border border-dashed py-16 text-center'>
          <div className='bg-muted mb-3 rounded-lg p-3'>
            <WorkflowIcon className='text-muted-foreground size-6' />
          </div>
          <p className='text-sm font-medium'>还没有工作流</p>
          <p className='text-muted-foreground mt-1 max-w-md text-xs'>
            新建工作流将创建包含 开始 → Agent A → Agent B →
            结束 的可编辑草稿骨架。
          </p>
          <Button className='mt-4' onClick={() => setCreateOpen(true)} size='sm'>
            <Plus className='size-4' />
            新建工作流
          </Button>
        </div>
      ) : (
        <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-3'>
          {workflows.map((workflow) => (
            <Card
              className='hover:border-primary/50 cursor-pointer transition-colors'
              key={workflow.id}
              onClick={() =>
                void navigate({
                  to: '/workflows/$workflowId',
                  params: { workflowId: workflow.id },
                })
              }
            >
              <CardHeader>
                <div className='flex items-start justify-between gap-2'>
                  <CardTitle className='line-clamp-1 text-base'>
                    {workflow.name}
                  </CardTitle>
                  {workflow.publishedVersion !== null ? (
                    <Badge>已发布 v{workflow.publishedVersion}</Badge>
                  ) : (
                    <Badge variant='secondary'>未发布</Badge>
                  )}
                </div>
                <CardDescription className='truncate font-mono text-[11px]'>
                  {workflow.id}
                </CardDescription>
              </CardHeader>
              <CardContent className='text-muted-foreground flex items-center justify-between text-xs'>
                <span>草稿 revision {workflow.draftRevision}</span>
                <span>{new Date(workflow.updatedAt).toLocaleString('zh-CN')}</span>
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
          <div className='space-y-2'>
            <Label htmlFor='new-workflow-name'>工作流名称</Label>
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
          </div>
          <DialogFooter>
            <Button
              disabled={creating}
              onClick={() => setCreateOpen(false)}
              variant='outline'
            >
              取消
            </Button>
            <Button disabled={creating} onClick={() => void handleCreate()}>
              {creating && <Spinner className='size-4' />}
              创建
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Main>
  )
}
