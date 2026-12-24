import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { RunView } from '@/features/workflows/api/workflows-api'
import { invalidateRunData, queryKeys } from './queries'

export type RunStreamConnectionState = 'idle' | 'connecting' | 'live' | 'fallback'

const TERMINAL_STATUSES = new Set([
  'COMPLETED',
  'FAILED',
  'TERMINATED',
  'TIMED_OUT',
  'CANCELLED',
  'CANCELED',
])

interface UseRunStreamOptions {
  enabled?: boolean
  onUpdate?: (run: RunView) => void
  onComplete?: (run: RunView) => void
}

/**
 * 订阅 /api/runs/:runId/stream 的实时 SSE 执行流：
 * 每次收到节点进度帧立即写入 TanStack Query 缓存并触发回调；
 * 到达终态后自动关闭连接并刷新关联列表；如遇代理不支持 SSE 自动降级为常规查询。
 */
export function useRunStream(
  runId: string | null | undefined,
  options: UseRunStreamOptions = {}
): RunStreamConnectionState {
  const { enabled = true, onUpdate, onComplete } = options
  const queryClient = useQueryClient()
  const [connectionState, setConnectionState] =
    useState<RunStreamConnectionState>('idle')
  const onUpdateRef = useRef(onUpdate)
  const onCompleteRef = useRef(onComplete)

  useEffect(() => {
    onUpdateRef.current = onUpdate
    onCompleteRef.current = onComplete
  }, [onUpdate, onComplete])

  useEffect(() => {
    if (!enabled || !runId || typeof EventSource === 'undefined') {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setConnectionState('idle')
      return
    }

    let closed = false
    setConnectionState('connecting')

    const source = new EventSource(
      `/api/runs/${encodeURIComponent(runId)}/stream`
    )

    const handleRunFrame = (event: MessageEvent<string>) => {
      if (closed) return
      try {
        const run = JSON.parse(event.data) as RunView
        setConnectionState('live')
        queryClient.setQueryData(queryKeys.run(runId), run)
        onUpdateRef.current?.(run)

        if (TERMINAL_STATUSES.has(run.status)) {
          closed = true
          source.close()
          setConnectionState('idle')
          void invalidateRunData(queryClient, runId)
          onCompleteRef.current?.(run)
        }
      } catch {
        // 忽略格式异常的事件帧
      }
    }

    const handleDone = () => {
      if (closed) return
      closed = true
      source.close()
      setConnectionState('idle')
    }

    source.addEventListener('run', handleRunFrame as EventListener)
    source.addEventListener('done', handleDone)

    source.onopen = () => {
      if (!closed) setConnectionState('live')
    }

    source.onerror = () => {
      if (closed) return
      closed = true
      source.close()
      setConnectionState('fallback')
    }

    return () => {
      closed = true
      source.removeEventListener('run', handleRunFrame as EventListener)
      source.removeEventListener('done', handleDone)
      source.close()
    }
  }, [enabled, runId, queryClient])

  return connectionState
}
