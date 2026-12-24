import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'
import { MAX_WORKFLOW_IMPORT_BYTES } from '@workbench-workflow/contracts'
import { LocalApiError, LocalApiStore } from './local-api-store'

const TERMINAL_RUN_STATUSES = new Set([
  'COMPLETED',
  'FAILED',
  'TERMINATED',
  'TIMED_OUT',
  'CANCELLED',
  'CANCELED',
])

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let totalBytes = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += buf.byteLength
    if (totalBytes > MAX_WORKFLOW_IMPORT_BYTES) {
      throw new LocalApiError(413, '请求体超过 2 MB 大小限制')
    }
    chunks.push(buf)
  }
  if (chunks.length === 0) return undefined
  const raw = Buffer.concat(chunks).toString('utf-8').trim()
  if (!raw) return undefined
  try {
    return JSON.parse(raw) as unknown
  } catch {
    throw new LocalApiError(400, '请求体不是合法的 JSON')
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.statusCode = status
  if (status === 204 || payload === undefined) {
    res.end()
    return
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(payload))
}

function writeSseEvent(res: ServerResponse, event: string, data: unknown) {
  if (res.writableEnded || res.destroyed) return
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

function handleRunSseStream(
  req: IncomingMessage,
  res: ServerResponse,
  store: LocalApiStore,
  runId: string
) {
  let initialSnapshot: ReturnType<LocalApiStore['getRunView']>
  try {
    initialSnapshot = store.getRunView(runId)
  } catch (error) {
    if (error instanceof LocalApiError) {
      sendJson(res, error.status, {
        message: error.message,
        issues: error.issues,
      })
      return
    }
    sendJson(res, 500, { message: '无法建立运行状态流' })
    return
  }

  res.statusCode = 200
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('Connection', 'keep-alive')
  res.setHeader('X-Accel-Buffering', 'no')
  res.flushHeaders?.()

  writeSseEvent(res, 'run', initialSnapshot)

  if (TERMINAL_RUN_STATUSES.has(initialSnapshot.status)) {
    writeSseEvent(res, 'done', { runId, status: initialSnapshot.status })
    res.end()
    return
  }

  let closed = false
  let unsubscribe = () => {}
  const heartbeat = setInterval(() => {
    if (!closed && !res.writableEnded) {
      res.write(': keep-alive\n\n')
    }
  }, 15_000)

  const cleanup = () => {
    if (closed) return
    closed = true
    clearInterval(heartbeat)
    unsubscribe()
  }

  unsubscribe = store.subscribeRun(runId, (updatedRun) => {
    if (closed) return
    writeSseEvent(res, 'run', updatedRun)
    if (TERMINAL_RUN_STATUSES.has(updatedRun.status)) {
      writeSseEvent(res, 'done', { runId, status: updatedRun.status })
      cleanup()
      res.end()
    }
  })

  req.on('close', cleanup)
  res.on('close', cleanup)
}

function attachMiddleware(
  middlewares: {
    use: (
      fn: (
        req: IncomingMessage,
        res: ServerResponse,
        next: (err?: unknown) => void
      ) => void
    ) => void
  },
  store: LocalApiStore
) {
  middlewares.use((req, res, next) => {
    const url = req.url ?? '/'
    if (!url.startsWith('/api/') && url !== '/api') {
      next()
      return
    }
    const method = (req.method ?? 'GET').toUpperCase()
    const parsedUrl = new URL(url, 'http://localhost:3000')
    const pathname = parsedUrl.pathname.replace(/\/+$/, '') || '/'

    // 实时 SSE 执行进度流
    const streamMatch = pathname.match(/^\/api\/runs\/([^/]+)\/stream$/)
    if (method === 'GET' && streamMatch) {
      handleRunSseStream(req, res, store, decodeURIComponent(streamMatch[1]))
      return
    }

    void (async () => {
      try {
        const body =
          method === 'GET' || method === 'HEAD'
            ? undefined
            : await readJsonBody(req)
        const result = store.handle(method, url, body, req.headers)
        sendJson(res, result.status, result.body)
      } catch (error) {
        if (error instanceof LocalApiError) {
          sendJson(res, error.status, {
            message: error.message,
            issues: error.issues,
            ...(error.code ? { code: error.code } : {}),
          })
          return
        }
        sendJson(res, 500, {
          message:
            error instanceof Error ? error.message : '本地模拟接口处理失败',
        })
      }
    })()
  })
}

/**
 * Vite dev/preview plugin serving /api/* (including real-time SSE run streams)
 * from an in-memory store when no external BACKEND_URL is configured.
 */
export function localApiPlugin(): Plugin {
  const store = new LocalApiStore({ stepDelayMs: 420 })
  return {
    name: 'workbench-local-api',
    configureServer(server) {
      attachMiddleware(server.middlewares, store)
    },
    configurePreviewServer(server) {
      attachMiddleware(server.middlewares, store)
    },
  }
}
