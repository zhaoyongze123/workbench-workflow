import { useEffect, useState } from 'react'
import { apiRequest } from '@/lib/api-client'
import {
  createInitialAgentSessionState,
  isTurnTerminalStatus,
  reduceAgentSessionSnapshot,
  reduceAgentStreamEvent,
  type AgentSessionState,
  type AgentSessionView,
  type AgentStreamEvent,
} from './agent-session-reducer'

export interface UseAgentSessionResult {
  state: AgentSessionState
  loading: boolean
  error: string | null
  streaming: boolean
  reload: () => void
}

/**
 * 按需加载 Agent 多轮会话并仅在活跃流式阶段建立 SSE 连接；
 * 折叠、卸载或到达终态时自动关闭连接，避免并发消耗。
 */
export function useAgentSession(
  runId: string | undefined,
  taskId: string | null | undefined,
  enabled = true
): UseAgentSessionResult {
  const [state, setState] = useState<AgentSessionState>(() =>
    createInitialAgentSessionState()
  )
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [streaming, setStreaming] = useState(false)
  const [nonce, setNonce] = useState(0)

  const reload = () => setNonce((n) => n + 1)

  useEffect(() => {
    if (!enabled || !runId || !taskId) {
      return
    }

    let cancelled = false
    let source: EventSource | null = null

    const load = async () => {
      setLoading(true)
      setError(null)
      try {
        const session = await apiRequest<AgentSessionView>(
          `/api/runs/${encodeURIComponent(runId)}/tasks/${encodeURIComponent(taskId)}/session`
        )
        if (cancelled) return
        setState((prev) => reduceAgentSessionSnapshot(prev, session))
        setLoading(false)

        const activeTurn = session.turns.find((t) => t.taskId === taskId)
        const shouldStream =
          session.hasLiveStream &&
          activeTurn &&
          !isTurnTerminalStatus(activeTurn.status) &&
          typeof EventSource !== 'undefined'

        if (!shouldStream) {
          setStreaming(false)
          return
        }

        setStreaming(true)
        source = new EventSource(
          `/api/runs/${encodeURIComponent(runId)}/tasks/${encodeURIComponent(taskId)}/stream`
        )

        source.addEventListener('session_snapshot', (ev: MessageEvent<string>) => {
          if (cancelled) return
          try {
            const snapshot = JSON.parse(ev.data) as AgentSessionView
            setState((prev) => reduceAgentSessionSnapshot(prev, snapshot))
          } catch {
            // 忽略异常帧
          }
        })

        source.addEventListener('agent_event', (ev: MessageEvent<string>) => {
          if (cancelled) return
          try {
            const agentEvent = JSON.parse(ev.data) as AgentStreamEvent
            setState((prev) => reduceAgentStreamEvent(prev, agentEvent))
          } catch {
            // 忽略异常帧
          }
        })

        source.addEventListener('done', () => {
          if (cancelled) return
          setStreaming(false)
          source?.close()
          source = null
        })

        source.addEventListener('stream_error', () => {
          if (cancelled) return
          setStreaming(false)
          source?.close()
          source = null
        })

        source.onerror = () => {
          if (cancelled) return
          setStreaming(false)
          source?.close()
          source = null
        }
      } catch (err) {
        if (cancelled) return
        setLoading(false)
        setStreaming(false)
        setError(err instanceof Error ? err.message : String(err))
      }
    }

    void load()

    return () => {
      cancelled = true
      setStreaming(false)
      source?.close()
      source = null
    }
  }, [enabled, runId, taskId, nonce])

  return { state, loading, error, streaming, reload }
}
