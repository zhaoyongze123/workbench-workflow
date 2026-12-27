import { AlertTriangle, CheckCircle2, Info, Loader2 } from 'lucide-react'
import { InfoTooltip } from '@/components/info-tooltip'
import type { WorkflowValidationIssue, WorkflowValidationResponse } from './api/workflows-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useWorkflowEditorStore } from './store/workflow-editor-store'

interface ValidationIssuesDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  loading: boolean
  result: WorkflowValidationResponse | null
  onRevalidate?: () => void | Promise<void>
  additionalIssues?: WorkflowValidationIssue[]
  onLocateIssue?: (issue: WorkflowValidationIssue) => void
}

export function ValidationIssuesDialog({
  open,
  onOpenChange,
  loading,
  result,
  onRevalidate,
  additionalIssues = [],
  onLocateIssue,
}: ValidationIssuesDialogProps) {
  const { canvas, focusNode, selectEdge } = useWorkflowEditorStore()
  const issues = [...(result?.issues ?? []), ...additionalIssues]
  const errors = issues.filter((issue) => issue.severity === 'error')
  const warnings = issues.filter((issue) => issue.severity === 'warning')

  const locateIssue = (issue: (typeof issues)[number]) => {
    if (issue.nodeId) {
      focusNode(issue.nodeId)
      onLocateIssue?.(issue)
      onOpenChange(false)
      return
    }
    if (issue.edgeId) {
      selectEdge(issue.edgeId)
      onLocateIssue?.(issue)
      onOpenChange(false)
    }
  }

  const nodeLabel = (nodeId: string): string => {
    const node = canvas.nodes.find((item) => item.id === nodeId)
    return node ? node.label : nodeId
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className='sm:max-w-xl' data-testid='validation-dialog'>
        <DialogHeader>
          <DialogTitle className='flex items-center gap-1.5'>
            <span>问题与待配置项</span>
            <InfoTooltip content='阻断问题修复后才能发布；风险提示不阻止发布。' />
          </DialogTitle>
        </DialogHeader>

        {loading ? (
          <div className='text-muted-foreground flex items-center justify-center gap-2 py-10 text-sm'>
            <Loader2 className='size-4 animate-spin' />
            正在校验草稿…
          </div>
        ) : result === null && issues.length === 0 ? (
          <div className='text-muted-foreground py-10 text-center text-sm'>
            尚未执行校验
          </div>
        ) : issues.length === 0 ? (
          <div className='flex flex-col items-center gap-2 py-10 text-center'>
            <CheckCircle2 className='size-8 text-green-600' />
            <p className='text-sm font-medium'>校验通过，可以发布</p>
          </div>
        ) : (
          <div className='max-h-[55vh] space-y-4 overflow-y-auto pr-1'>
            <div className='flex flex-wrap gap-2'>
              <Badge variant={errors.length > 0 ? 'destructive' : 'secondary'}>
                阻断 {errors.length}
              </Badge>
              <Badge variant='outline'>风险 {warnings.length}</Badge>
            </div>

            {errors.length > 0 && (
              <div className='space-y-2'>
                <div className='flex items-center gap-1.5 text-xs font-medium text-red-600'>
                  <AlertTriangle className='size-3.5' />
                  阻断问题
                </div>
                {errors.map((issue, index) => (
                  <button
                    className='hover:bg-muted/60 flex w-full items-start gap-2 rounded-md border border-red-500/20 bg-red-500/5 p-2.5 text-left transition-colors disabled:cursor-default'
                    data-testid='validation-issue-error'
                    disabled={!issue.nodeId && !issue.edgeId}
                    key={`error-${index}`}
                    onClick={() => locateIssue(issue)}
                    type='button'
                  >
                    <AlertTriangle className='mt-0.5 size-3.5 shrink-0 text-red-600' />
                    <div className='min-w-0 flex-1'>
                      <p className='text-xs leading-relaxed text-red-700 dark:text-red-400'>
                        {issue.message}
                      </p>
                      {(issue.nodeId || issue.edgeId) && (
                        <p className='text-muted-foreground mt-1 font-mono text-[11px]'>
                          {issue.nodeId
                            ? `定位节点：${nodeLabel(issue.nodeId)}`
                            : `定位连线：${issue.edgeId}`}
                        </p>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}

            {warnings.length > 0 && (
              <div className='space-y-2'>
                <div className='text-muted-foreground flex items-center gap-1.5 text-xs font-medium'>
                  <Info className='size-3.5' />
                  风险提示
                </div>
                {warnings.map((issue, index) => (
                  <button
                    className='hover:bg-muted/60 flex w-full items-start gap-2 rounded-md border bg-amber-500/5 p-2.5 text-left transition-colors disabled:cursor-default'
                    data-testid='validation-issue-warning'
                    disabled={!issue.nodeId}
                    key={`warning-${index}`}
                    onClick={() => locateIssue(issue)}
                    type='button'
                  >
                    <Info className='mt-0.5 size-3.5 shrink-0 text-amber-600' />
                    <div className='min-w-0 flex-1'>
                      <p className='text-xs leading-relaxed'>{issue.message}</p>
                      {issue.nodeId && (
                        <p className='text-muted-foreground mt-1 font-mono text-[11px]'>
                          定位节点：{nodeLabel(issue.nodeId)}
                        </p>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button
            disabled={loading}
            onClick={() => onOpenChange(false)}
            type='button'
            variant='outline'
          >
            关闭
          </Button>
          {onRevalidate && (
            <Button
              disabled={loading}
              onClick={() => void onRevalidate()}
              type='button'
            >
              {loading ? <Loader2 className='size-4 animate-spin' /> : null}
              重新校验
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
