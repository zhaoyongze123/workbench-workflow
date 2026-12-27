import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import type {
  RunView,
  WorkflowSummary,
} from '@/features/workflows/api/workflows-api'
import { rerunRun } from './api'
import { ConfirmDialog } from './confirm-dialog'

type SourceRun = Pick<RunView, 'runId' | 'workflowId' | 'workflowVersion'> & {
  versionLabel?: string | null
}
type Target = Pick<
  WorkflowSummary,
  'id' | 'publishedVersion' | 'publishedVersionLabel'
>
export type StartRerun = (runId: string) => ReturnType<typeof rerunRun>

export function planRerun(
  source: SourceRun | SourceRun[],
  workflows: Target[]
) {
  const versions = new Map(workflows.map((workflow) => [workflow.id, workflow]))
  const runs = Array.isArray(source) ? source : [source]
  const targets = new Map<string, number>()
  let changes = 0
  let description = ''
  for (const run of runs) {
    const current = versions.get(run.workflowId)
    if (!current?.publishedVersion) return null
    targets.set(run.runId, current.publishedVersion)
    if (run.workflowVersion !== current.publishedVersion) {
      changes++
      description = `原运行使用 v${run.versionLabel || run.workflowVersion}，将使用原输入，按当前正式版 v${current.publishedVersionLabel || current.publishedVersion} 从头执行。`
    }
  }
  if (Array.isArray(source)) {
    description = `将使用原输入，按各流程当前正式版从头执行 ${runs.length} 条记录，其中 ${changes} 条版本已变更。测试记录会跳过。`
  }
  return { targets, description }
}

export function useRerun(workflows: WorkflowSummary[]) {
  const [pending, setPending] = useState<{
    description: string
    submit: () => void
  } | null>(null)
  const request = useCallback(
    (
      source: SourceRun | SourceRun[],
      onSubmit: (start: StartRerun) => void
    ) => {
      const plan = planRerun(source, workflows)
      if (!plan) {
        toast.error('无法确认当前正式版本，请刷新流程列表后重试')
        return
      }
      // 弹窗确认的是当时展示的版本。并发切版由后端在受理事务中拒绝。
      const submit = () =>
        onSubmit((id) => {
          const expectedVersion = plan.targets.get(id)
          if (!expectedVersion) throw new Error('运行不在本次选择范围内')
          return rerunRun(id, expectedVersion)
        })
      if (!plan.description) return submit()
      setPending({
        description: plan.description + ' 已完成的业务操作可能再次发生。',
        submit,
      })
    },
    [workflows]
  )

  const confirmation = (
    <ConfirmDialog
      confirmLabel='确认重新执行'
      description={pending?.description ?? ''}
      onConfirm={() => pending?.submit()}
      onOpenChange={(open) => {
        if (!open) setPending(null)
      }}
      open={pending !== null}
      title='确认按当前正式版重新执行？'
    />
  )
  return { request, confirmation }
}
