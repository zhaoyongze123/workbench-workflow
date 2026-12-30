/**
 * Workbench Agent SSE 线格式解析器（严格对齐平台源码核查第 3 章协议）：
 * - 每帧由可选 `id:` 行和一行或多行 `data:` JSON 组成，空行分隔，不写 SSE `event:`；
 * - 事件类型取 JSON 载荷的 `type` 字段；
 * - 忽略 `: heartbeat` 等注释行；
 * - 禁止按 SSE `id:` 去重（平台终态帧可能与 `run.snapshot` 共用同一个 id）。
 */

export type AgentStreamEventBase = {
  eventId?: string;
  cursor?: string;
  timestamp?: string;
  sseId?: string;
};

export type AgentStreamEvent =
  | (AgentStreamEventBase & {
      type: 'run.snapshot';
      runId: string;
      status: string;
      answer?: string;
      interactionRequired: boolean;
    })
  | (AgentStreamEventBase & {
      type: 'run.started';
      runId: string;
      summary?: string;
    })
  | (AgentStreamEventBase & {
      type: 'run.progress';
      runId: string;
      summary?: string;
    })
  | (AgentStreamEventBase & {
      type: 'artifact.created';
      runId: string;
      outputId?: string;
      name?: string;
    })
  | (AgentStreamEventBase & {
      type: 'message.delta';
      runId: string;
      messageId: string;
      messageIndex?: number;
      delta: string;
    })
  | (AgentStreamEventBase & {
      type: 'message.segment.completed';
      runId: string;
      messageId: string;
      content: string;
    })
  | (AgentStreamEventBase & {
      type: 'interaction.requested';
      runId: string;
      interactionRequired: boolean;
    })
  | (AgentStreamEventBase & {
      type: 'tool.started';
      runId: string;
      toolCallId: string;
      toolExecutionId?: string;
      toolKey: string;
      displayName?: string;
      actionKey?: string;
      arguments?: Record<string, unknown>;
      argumentsTruncated?: boolean;
    })
  | (AgentStreamEventBase & {
      type: 'tool.completed';
      runId: string;
      toolCallId: string;
      toolExecutionId?: string;
      toolKey: string;
      displayName?: string;
      actionKey?: string;
      durationMs?: number;
      resultSummary?: {
        success?: boolean;
        imageCount?: number;
      };
      result?: {
        content?: string | null;
        details?: Record<string, unknown> | null;
      };
      resultContentTruncated?: boolean;
      resultDetailsTruncated?: boolean;
    })
  | (AgentStreamEventBase & {
      type: 'tool.failed';
      runId: string;
      toolCallId: string;
      toolExecutionId?: string;
      toolKey: string;
      displayName?: string;
      actionKey?: string;
      durationMs?: number;
      errorCode?: string | null;
      resultSummary?: {
        success?: boolean;
        imageCount?: number;
      };
      code?: string | null;
      message?: string | null;
    })
  | (AgentStreamEventBase & {
      type: 'run.completed';
      runId: string;
      status: string;
    })
  | (AgentStreamEventBase & {
      type: 'run.failed';
      runId: string;
      status: string;
      errorCode?: string | null;
      errorMessage?: string | null;
    })
  | (AgentStreamEventBase & {
      type: 'run.cancelled';
      runId: string;
      status: string;
    });

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readOptionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readToolSummary(
  toolObj: Record<string, unknown> | undefined,
  record: Record<string, unknown>,
  eventId?: string,
) {
  const toolExecutionId =
    typeof toolObj?.executionId === 'string'
      ? toolObj.executionId
      : typeof record.toolExecutionId === 'string'
        ? record.toolExecutionId
        : undefined;
  const toolCallId =
    (typeof record.toolCallId === 'string' && record.toolCallId
      ? record.toolCallId
      : undefined) ??
    toolExecutionId ??
    eventId ??
    '';
  const toolKey =
    typeof toolObj?.name === 'string' && toolObj.name
      ? toolObj.name
      : typeof record.toolKey === 'string' && record.toolKey
        ? record.toolKey
        : 'tool';
  const displayName =
    typeof toolObj?.displayName === 'string' && toolObj.displayName.trim()
      ? toolObj.displayName.trim()
      : undefined;
  const actionKey =
    typeof toolObj?.actionKey === 'string' && toolObj.actionKey.trim()
      ? toolObj.actionKey.trim()
      : undefined;
  const durationMs = readOptionalNumber(toolObj?.durationMs);
  const errorCode =
    typeof toolObj?.errorCode === 'string'
      ? toolObj.errorCode
      : typeof record.code === 'string'
        ? record.code
        : null;
  const rawResult = readRecord(toolObj?.result);
  const resultSummary =
    rawResult &&
    (typeof rawResult.success === 'boolean' ||
      typeof rawResult.imageCount === 'number')
      ? {
          ...(typeof rawResult.success === 'boolean'
            ? { success: rawResult.success }
            : {}),
          ...(typeof rawResult.imageCount === 'number' &&
          Number.isFinite(rawResult.imageCount)
            ? { imageCount: rawResult.imageCount }
            : {}),
        }
      : undefined;

  return {
    toolCallId,
    ...(toolExecutionId ? { toolExecutionId } : {}),
    toolKey,
    ...(displayName ? { displayName } : {}),
    ...(actionKey ? { actionKey } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(errorCode !== null ? { errorCode } : {}),
    ...(resultSummary ? { resultSummary } : {}),
  };
}

export function normalizeAgentStreamEvent(
  record: Record<string, unknown>,
  fallbackRunId?: string,
  sseId?: string,
): AgentStreamEvent | null {
  const type = typeof record.type === 'string' ? record.type : '';
  const runId =
    typeof record.runId === 'string' && record.runId
      ? record.runId
      : (fallbackRunId ?? '');
  if (!type || !runId) return null;

  const eventId =
    typeof record.eventId === 'string' && record.eventId
      ? record.eventId
      : undefined;
  const cursor =
    typeof record.cursor === 'string' && record.cursor
      ? record.cursor
      : undefined;
  const timestamp =
    typeof record.timestamp === 'string' && record.timestamp
      ? record.timestamp
      : undefined;

  const base: AgentStreamEventBase = {
    ...(eventId ? { eventId } : {}),
    ...(cursor ? { cursor } : {}),
    ...(timestamp ? { timestamp } : {}),
    ...(sseId ? { sseId } : {}),
  };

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
    case 'message.delta': {
      const msgObj = readRecord(record.message);
      const delta =
        typeof msgObj?.delta === 'string'
          ? msgObj.delta
          : typeof record.delta === 'string'
            ? record.delta
            : null;
      if (delta === null) return null;
      const messageId =
        typeof msgObj?.id === 'string'
          ? msgObj.id
          : typeof record.messageId === 'string'
            ? record.messageId
            : '';
      const messageIndex = readOptionalNumber(msgObj?.index);
      return {
        type: 'message.delta',
        runId,
        messageId,
        ...(messageIndex !== undefined ? { messageIndex } : {}),
        delta,
        ...base,
      };
    }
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
    case 'tool.started': {
      const toolObj = readRecord(record.tool);
      const summary = readToolSummary(toolObj, record, eventId);
      return {
        type: 'tool.started',
        runId,
        ...summary,
        arguments: readRecord(record.arguments),
        argumentsTruncated: record.argumentsTruncated === true,
        ...base,
      };
    }
    case 'tool.completed': {
      const toolObj = readRecord(record.tool);
      const summary = readToolSummary(toolObj, record, eventId);
      return {
        type: 'tool.completed',
        runId,
        ...summary,
        result: readRecord(record.result) as
          | { content?: string | null; details?: Record<string, unknown> | null }
          | undefined,
        resultContentTruncated: record.resultContentTruncated === true,
        resultDetailsTruncated: record.resultDetailsTruncated === true,
        ...base,
      };
    }
    case 'tool.failed': {
      const toolObj = readRecord(record.tool);
      const summary = readToolSummary(toolObj, record, eventId);
      return {
        type: 'tool.failed',
        runId,
        ...summary,
        code: summary.errorCode ?? null,
        message: typeof record.message === 'string' ? record.message : null,
        ...base,
      };
    }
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
  return normalizeAgentStreamEvent(
    parsed as Record<string, unknown>,
    undefined,
    sseId,
  );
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
