import { History, RefreshCw, RotateCcw } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import * as api from './api/workflows-api'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'

interface WorkflowVersionsPanelProps {
  workflowId: string
  currentVersion: number | null
  /** 面板是否可见，避免在未切换到版本标签时发起冗余请求 */
  isActive?: boolean
  /** 发布/回滚后变化，触发历史列表重新加载 */
  refreshKey: number | null
  onRollbackVersion: (version: number) => Promise<void>
}

export function WorkflowVersionsPanel({
  workflowId,
  currentVersion,
  isActive = true,
  refreshKey,
  onRollbackVersion,
}: WorkflowVersionsPanelProps) {
  const [versions, setVersions] = useState<api.WorkflowVersionSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [confirmVersion, setConfirmVersion] = useState<number | null>(null)
  const [rollingBack, setRollingBack] = useState(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const load = useCallback(
    async (showLoading = true) => {
      if (showLoading && mountedRef.current) setLoading(true)
      try {
        const list = await api.listWorkflowVersions(workflowId)
        if (!mountedRef.current) return
        setVersions(list)
        setError(null)
      } catch (err) {
        if (!mountedRef.current) return
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (showLoading && mountedRef.current) setLoading(false)
      }
    },
    [workflowId]
  )

  useEffect(() => {
    if (!isActive) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [isActive, load, currentVersion, refreshKey])

  const handleRollback = async () => {
    if (confirmVersion === null) return
    setRollingBack(true)
    try {
      await onRollbackVersion(confirmVersion)
      setConfirmVersion(null)
    } catch {
      // 失败提示由上层统一 toast，保留确认框便于重试
    } finally {
      setRollingBack(false)
    }
  }

  return (
    <div className='space-y-4 p-4' data-testid='version-history'>
      <div className='flex items-center justify-between gap-2'>
        <div>
          <h2 className='font-semibold'>发布版本历史</h2>
          <p className='text-muted-foreground mt-0.5 text-xs'>
            每次发布生成不可变快照；回滚只切换当前发布版本，不修改草稿
          </p>
        </div>
        <Button
          aria-label='刷新版本历史'
          disabled={loading}
          onClick={() => void load()}
          size='icon'
          title='刷新版本历史'
          type='button'
          variant='outline'
        >
          <RefreshCw className={loading ? 'size-3.5 animate-spin' : 'size-3.5'} />
        </Button>
      </div>

      {loading ? (
        <div className='flex items-center justify-center py-10'>
          <Spinner />
        </div>
      ) : error ? (
        <div className='space-y-2 py-6 text-center'>
          <p className='text-destructive text-xs'>加载版本历史失败：{error}</p>
          <Button
            onClick={() => void load()}
            size='sm'
            type='button'
            variant='outline'
          >
            重试
          </Button>
        </div>
      ) : versions.length === 0 ? (
        <div className='text-muted-foreground flex flex-col items-center gap-2 rounded-lg border border-dashed p-6 text-center text-xs'>
          <History className='size-5' />
          尚无发布版本，点击工具栏“发布”后在此查看历史。
        </div>
      ) : (
        <div className='space-y-2'>
          {versions.map((version) => {
            const isCurrent = version.isCurrent || version.version === currentVersion
            const displayVersion = api.formatWorkflowVersion(
              version.version,
              version.versionLabel
            )
            return (
              <div
                className='flex items-center justify-between gap-3 rounded-md border p-3'
                data-testid='version-item'
                key={version.version}
              >
                <div className='min-w-0 space-y-1'>
                  <div className='flex flex-wrap items-center gap-2'>
                    <span className='font-mono text-sm font-semibold'>
                      {displayVersion}
                    </span>
                    {isCurrent && <Badge>当前发布版本</Badge>}
                    <Badge variant='outline'>
                      {version.workflowDef.tasks.length} 个任务
                    </Badge>
                  </div>
                  {version.releaseNotes && (
                    <p className='text-foreground/85 text-xs'>
                      {version.releaseNotes}
                    </p>
                  )}
                  <p className='text-muted-foreground text-[11px]'>
                    发布时间：
                    {new Date(version.createdAt).toLocaleString('zh-CN')}
                  </p>
                </div>
                <Button
                  aria-label={`回滚到 ${displayVersion}`}
                  disabled={isCurrent || rollingBack}
                  onClick={() => setConfirmVersion(version.version)}
                  size='sm'
                  title={isCurrent ? '当前已是该版本' : `回滚到 ${displayVersion}`}
                  type='button'
                  variant='outline'
                >
                  <RotateCcw className='size-3.5' />
                  回滚
                </Button>
              </div>
            )
          })}
        </div>
      )}

      <AlertDialog
        onOpenChange={(open) => {
          if (!open && !rollingBack) setConfirmVersion(null)
        }}
        open={confirmVersion !== null}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              回滚到发布版本 v{confirmVersion}
            </AlertDialogTitle>
            <AlertDialogDescription>
              系统会重新校验 v{confirmVersion}{' '}
              的历史快照并确认 Conductor 版本仍存在；确认后仅切换当前发布版本，不修改当前草稿，已有运行记录保留原版本结果。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={rollingBack}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={rollingBack}
              onClick={(event) => {
                event.preventDefault()
                void handleRollback()
              }}
            >
              {rollingBack ? '切换中…' : `确认回滚到 v${confirmVersion}`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
