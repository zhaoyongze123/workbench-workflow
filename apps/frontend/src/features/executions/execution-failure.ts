import type { EditorCanvasDocument } from '@workbench-workflow/contracts'
import type { RunTaskView } from '@/features/workflows/api/workflows-api'

export function normalizeBaseNodeId(
  refName: string | null,
  canvas?: EditorCanvasDocument | null
): string {
  if (!refName) return ''
  // 先按快照中的原始 ID 解析，避免把业务节点名末尾的数字当作循环轮次。
  if (canvas?.nodes.some((node) => node.id === refName)) return refName
  const withoutIter = refName.replace(/(__\d+)+$/, '')
  if (canvas?.nodes.some((node) => node.id === withoutIter)) return withoutIter
  if (withoutIter.endsWith('__outputs')) {
    const condition = canvas?.nodes.find(
      (node) =>
        node.kind === 'condition' && withoutIter.startsWith(node.id + '__')
    )
    if (condition) return condition.id
  }
  return withoutIter
    .replace(
      /(__init_vars|__eval_exit|__update_vars|__max_guard|__max_exceeded|__outputs|__merge_outputs)$/,
      ''
    )
    .replace(
      /^(loop_init_|loop_eval_|loop_update_|loop_guard_|loop_exceeded_)/,
      ''
    )
}

/** 已重试成功的步骤不再指向旧失败。优先定位业务任务，再退回外层控制任务。 */
export function failedTask(tasks: RunTaskView[]) {
  const seen = new Set<string>()
  let control: RunTaskView | undefined
  for (let index = tasks.length - 1; index >= 0; index--) {
    const task = tasks[index]
    if (task.referenceTaskName) {
      const key = JSON.stringify([task.referenceTaskName, task.iteration])
      if (seen.has(key)) continue
      seen.add(key)
    }
    if (
      !['FAILED', 'TIMED_OUT', 'FAILED_WITH_TERMINAL_ERROR'].includes(
        task.status ?? ''
      )
    )
      continue
    if (task.taskType === 'DO_WHILE' || task.taskType === 'JOIN') {
      control ??= task
    } else {
      return task
    }
  }
  return control
}
