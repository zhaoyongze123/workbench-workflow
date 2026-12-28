import { describe, expect, it } from 'vitest';
import {
  parseSseEventStream,
  type AgentStreamEvent,
} from './agent-sse-parser.js';

function streamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

describe('agent-sse-parser (Workbench Channel-A & Tool Events)', () => {
  it('parses split UTF-8 chunks, ignores heartbeats, and preserves duplicate SSE ids between snapshot and terminal frames', async () => {
    const stream = streamFromChunks([
      ': heartbeat\n\nid: 7\ndata: {"type":"run.snapshot","runId":"9001","status":"streaming","answer":"","interactionRequired":false}\n\n',
      'data: {"type":"message.delta","runId":"9001","messageId":"m1","delta":"已整',
      '理"}\n\nid: 8\ndata: {"type":"message.segment.completed","runId":"9001","messageId":"m1","content":"已整理。"}\n\n',
      'id: 7\ndata: {"type":"run.completed","runId":"9001","status":"completed"}\n\n',
    ]);

    const events: AgentStreamEvent[] = [];
    for await (const ev of parseSseEventStream(stream)) {
      events.push(ev);
    }

    expect(events).toEqual([
      {
        type: 'run.snapshot',
        runId: '9001',
        status: 'streaming',
        answer: '',
        interactionRequired: false,
        sseId: '7',
      },
      {
        type: 'message.delta',
        runId: '9001',
        messageId: 'm1',
        delta: '已整理',
      },
      {
        type: 'message.segment.completed',
        runId: '9001',
        messageId: 'm1',
        content: '已整理。',
        sseId: '8',
      },
      {
        type: 'run.completed',
        runId: '9001',
        status: 'completed',
        sseId: '7',
      },
    ]);
  });

  it('parses tool.started, tool.completed, tool.failed, and interaction.requested frames', async () => {
    const stream = streamFromChunks([
      'id: 5\ndata: {"type":"tool.started","runId":"9005","toolCallId":"call_1","toolExecutionId":"9201","toolKey":"write","arguments":{"path":"report.txt"},"argumentsTruncated":false}\n\n',
      'id: 6\ndata: {"type":"tool.completed","runId":"9005","toolCallId":"call_1","toolExecutionId":"9201","toolKey":"write","result":{"content":"ok","details":{"bytesWritten":3}}}\n\n',
      'id: 7\ndata: {"type":"tool.failed","runId":"9005","toolCallId":"call_2","toolKey":"sql","code":"TIMEOUT","message":"query timeout"}\n\n',
      'id: 8\ndata: {"type":"interaction.requested","runId":"9005","interactionRequired":true}\n\n',
    ]);

    const events: AgentStreamEvent[] = [];
    for await (const ev of parseSseEventStream(stream)) {
      events.push(ev);
    }

    expect(events.map((e) => e.type)).toEqual([
      'tool.started',
      'tool.completed',
      'tool.failed',
      'interaction.requested',
    ]);
    expect(events[0]).toMatchObject({
      toolCallId: 'call_1',
      toolKey: 'write',
      arguments: { path: 'report.txt' },
    });
    expect(events[2]).toMatchObject({
      toolCallId: 'call_2',
      code: 'TIMEOUT',
      message: 'query timeout',
    });
  });

  it('parses real platform run.snapshot without answer, run.started, run.progress, and artifact.created', async () => {
    const stream = streamFromChunks([
      'event: run.snapshot\ndata: {"type":"run.snapshot","runId":"9010","status":"completed"}\n\n',
      'id: 1\nevent: run.progress\ndata: {"type":"run.progress","runId":"9010","summary":"run.queued"}\n\n',
      'id: 2\nevent: run.started\ndata: {"type":"run.started","runId":"9010","summary":"run.started"}\n\n',
      'id: 3\nevent: artifact.created\ndata: {"type":"artifact.created","runId":"9010","outputId":"out-1","name":"report.md"}\n\n',
    ]);

    const events: AgentStreamEvent[] = [];
    for await (const ev of parseSseEventStream(stream)) {
      events.push(ev);
    }

    expect(events).toEqual([
      {
        type: 'run.snapshot',
        runId: '9010',
        status: 'completed',
        interactionRequired: false,
      },
      {
        type: 'run.progress',
        runId: '9010',
        summary: 'run.queued',
        sseId: '1',
      },
      {
        type: 'run.started',
        runId: '9010',
        summary: 'run.started',
        sseId: '2',
      },
      {
        type: 'artifact.created',
        runId: '9010',
        outputId: 'out-1',
        name: 'report.md',
        sseId: '3',
      },
    ]);
  });
});
