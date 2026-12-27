import { describe, expect, it } from 'vitest'
import type { RunTaskView } from '@/features/workflows/api/workflows-api'
import { failedTask, normalizeBaseNodeId } from './execution-failure'

const task = (referenceTaskName: string, status: string, taskType = 'SIMPLE') =>
  ({ referenceTaskName, status, taskType }) as RunTaskView

describe('定位失败步骤', () => {
  it('跳过重试后已完成的任务，优先保留循环里的业务失败', () => {
    const failed = task('review__2', 'FAILED_WITH_TERMINAL_ERROR')
    expect(
      failedTask([
        failed,
        task('other', 'FAILED'),
        task('other', 'COMPLETED'),
        task('loop', 'FAILED', 'DO_WHILE'),
      ])
    ).toBe(failed)
    expect(normalizeBaseNodeId(failed.referenceTaskName)).toBe('review')
    expect(failedTask([failed, task('review__2', 'COMPLETED')])).toBeUndefined()
  })

  it('识别控制任务，保留数字后缀的真实节点 ID', () => {
    const canvas = {
      nodes: ['review__2', 'judge'].map((id) => ({
        id,
        kind: 'condition' as const,
        label: id,
        position: { x: 0, y: 0 },
      })),
      edges: [],
    }
    expect(normalizeBaseNodeId('review__2', canvas)).toBe('review__2')
    expect(normalizeBaseNodeId('judge__ok__outputs', canvas)).toBe('judge')
    expect(normalizeBaseNodeId('loop_guard_x')).toBe('x')
    expect(normalizeBaseNodeId('all__merge_outputs')).toBe('all')
  })
})
