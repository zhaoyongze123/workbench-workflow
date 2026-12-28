/**
 * Workbench Agent SSE 线格式解析器（严格对齐平台源码核查第 3 章协议）：
 * - 每帧由可选 `id:` 行和一行或多行 `data:` JSON 组成，空行分隔，不写 SSE `event:`；
 * - 事件类型取 JSON 载荷的 `type` 字段；
 * - 忽略 `: heartbeat` 等注释行；
 * - 禁止按 SSE `id:` 去重（平台终态帧可能与 `run.snapshot` 共用同一个 id）。
 */

export type AgentStreamEvent =
  | {
      type: 'run.snapshot';
      runId: string;
      status: string;
      answer?: string;
      interactionRequired: boolean;
      sseId?: string;
    }
  | {
      type: 'run.started';
      runId: string;
      summary?: string;
      sseId?: string;
    }
  | {
      type: 'run.progress';
      runId: string;
      summary?: string;
      sseId?: string;
    }
  | {
      type: 'artifact.created';
      runId: string;
      outputId?: string;
      name?: string;
      sseId?: string;
    }
  | {
      type: 'message.delta';
      runId: string;
      messageId: string;
      delta: string;
      sseId?: string;
    }
  | {
      type: 'message.segment.completed';
      runId: string;
      messageId: string;
      content: string;
      sseId?: string;
    }
  | {
      type: 'interaction.requested';
      runId: string;
      interactionRequired: boolean;
      sseId?: string;
    }
  | {
      type: 'tool.started';
      runId: string;
      toolCallId: string;
      toolExecutionId?: string;
      toolKey: string;
      arguments?: Record<string, unknown>;
      argumentsTruncated?: boolean;
      sseId?: string;
    }
  | {
      type: 'tool.completed';
      runId: string;
      toolCallId: string;
      toolExecutionId?: string;
      toolKey: string;
      result?: {
        content?: string | null;
        details?: Record<string, unknown> | null;
      };
      resultContentTruncated?: boolean;
      resultDetailsTruncated?: boolean;
      sseId?: string;
    }
  | {
      type: 'tool.failed';
      runId: string;
      toolCallId: string;
      toolExecutionId?: string;
      toolKey: string;
      code?: string | null;
      message?: string | null;
      sseId?: string;
    }
  | {
      type: 'run.completed';
      runId: string;
      status: string;
      sseId?: string;
    }
  | {
      type: 'run.failed';
      runId: string;
      status: string;
      errorCode?: string | null;
      errorMessage?: string | null;
      sseId?: string;
    }
  | {
      type: 'run.cancelled';
      runId: string;
      status: string;
      sseId?: string;
    };

function parseSseFrame(rawFrame: string): AgentStreamEvent | null {
  const lines = rawFrame.split(/\r?\n/);
  let sseId: string | undefined;
  const dataLines: string[] = [];

  for (const line of lines) {
    if (!line || line.startsWith(':')) continue;
    if (line.startsWith('id:')) {
      const value = line.slice(3).trim();
      if (value) sseId = value;
      continue;
    }
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  if (dataLines.length === 0) return null;
  const rawJson = dataLines.join('\n').trim();
  if (!rawJson || rawJson === '[DONE]') return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  const type = typeof record.type === 'string' ? record.type : '';
  const runId = typeof record.runId === 'string' ? record.runId : '';
  if (!type || !runId) return null;

  const base = sseId ? { sseId } : {};

  switch (type) {
    case 'run.snapshot':
      return {
        type: 'run.snapshot',
        runId,
        status: typeof record.status === 'string' ? record.status : 'queued',
        ...(typeof record.answer === 'string' ? { answer: record.answer } : {}),
        interactionRequired: record.interactionRequired === true,
        ...base,
      };
    case 'run.started':
      return {
        type: 'run.started',
        runId,
        ...(typeof record.summary === 'string' ? { summary: record.summary } : {}),
        ...base,
      };
    case 'run.progress':
      return {
        type: 'run.progress',
        runId,
        ...(typeof record.summary === 'string' ? { summary: record.summary } : {}),
        ...base,
      };
    case 'artifact.created':
      return {
        type: 'artifact.created',
        runId,
        ...(typeof record.outputId === 'string'
          ? { outputId: record.outputId }
          : {}),
        ...(typeof record.name === 'string' ? { name: record.name } : {}),
        ...base,
      };
    case 'message.delta':
      if (typeof record.delta !== 'string') return null;
      return {
        type: 'message.delta',
        runId,
        messageId:
          typeof record.messageId === 'string' ? record.messageId : '',
        delta: record.delta,
        ...base,
      };
    case 'message.segment.completed':
      if (typeof record.content !== 'string') return null;
      return {
        type: 'message.segment.completed',
        runId,
        messageId:
          typeof record.messageId === 'string' ? record.messageId : '',
        content: record.content,
        ...base,
      };
    case 'interaction.requested':
      return {
        type: 'interaction.requested',
        runId,
        interactionRequired: record.interactionRequired !== false,
        ...base,
      };
    case 'tool.started':
      return {
        type: 'tool.started',
        runId,
        toolCallId:
          typeof record.toolCallId === 'string' ? record.toolCallId : '',
        toolExecutionId:
          typeof record.toolExecutionId === 'string'
            ? record.toolExecutionId
            : undefined,
        toolKey: typeof record.toolKey === 'string' ? record.toolKey : 'tool',
        arguments:
          record.arguments &&
          typeof record.arguments === 'object' &&
          !Array.isArray(record.arguments)
            ? (record.arguments as Record<string, unknown>)
            : undefined,
        argumentsTruncated: record.argumentsTruncated === true,
        ...base,
      };
    case 'tool.completed':
      return {
        type: 'tool.completed',
        runId,
        toolCallId:
          typeof record.toolCallId === 'string' ? record.toolCallId : '',
        toolExecutionId:
          typeof record.toolExecutionId === 'string'
            ? record.toolExecutionId
            : undefined,
        toolKey: typeof record.toolKey === 'string' ? record.toolKey : 'tool',
        result:
          record.result &&
          typeof record.result === 'object' &&
          !Array.isArray(record.result)
            ? (record.result as {
                content?: string | null;
                details?: Record<string, unknown> | null;
              })
            : undefined,
        resultContentTruncated: record.resultContentTruncated === true,
        resultDetailsTruncated: record.resultDetailsTruncated === true,
        ...base,
      };
    case 'tool.failed':
      return {
        type: 'tool.failed',
        runId,
        toolCallId:
          typeof record.toolCallId === 'string' ? record.toolCallId : '',
        toolExecutionId:
          typeof record.toolExecutionId === 'string'
            ? record.toolExecutionId
            : undefined,
        toolKey: typeof record.toolKey === 'string' ? record.toolKey : 'tool',
        code: typeof record.code === 'string' ? record.code : null,
        message: typeof record.message === 'string' ? record.message : null,
        ...base,
      };
    case 'run.completed':
      return {
        type: 'run.completed',
        runId,
        status: typeof record.status === 'string' ? record.status : 'completed',
        ...base,
      };
    case 'run.failed':
      return {
        type: 'run.failed',
        runId,
        status: typeof record.status === 'string' ? record.status : 'failed',
        errorCode:
          typeof record.errorCode === 'string' ? record.errorCode : null,
        errorMessage:
          typeof record.errorMessage === 'string' ? record.errorMessage : null,
        ...base,
      };
    case 'run.cancelled':
      return {
        type: 'run.cancelled',
        runId,
        status: typeof record.status === 'string' ? record.status : 'cancelled',
        ...base,
      };
    default:
      return null;
  }
}

export async function* parseSseEventStream(
  stream: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<AgentStreamEvent> {
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    while (true) {
      if (signal?.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? '';
      for (const frame of frames) {
        const event = parseSseFrame(frame);
        if (event) yield event;
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      const trailing = parseSseFrame(buffer);
      if (trailing) yield trailing;
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
}
