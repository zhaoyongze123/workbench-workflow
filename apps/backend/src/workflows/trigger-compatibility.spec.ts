import { BadRequestException } from '@nestjs/common';
import type { PublishedWorkflowSnapshot } from '../common/database/schema.js';
import { assertTriggerCompatible } from './trigger-compatibility.js';

const snapshot = {
  canvas: {
    nodes: [
      { id: 'start_1', kind: 'start', label: '开始', position: { x: 0, y: 0 } },
    ],
    edges: [],
  },
  business: {
    nodes: {
      start_1: {
        kind: 'start',
        inputSchema: [
          { name: 'orderId', type: 'string', required: true },
          { name: 'region', type: 'string', required: true },
        ],
      },
    },
  },
} as const satisfies Pick<PublishedWorkflowSnapshot, 'canvas' | 'business'>;

describe('assertTriggerCompatible', () => {
  it('rejects a mapping field removed by the target published snapshot', () => {
    expect(() =>
      assertTriggerCompatible(
        'webhook',
        {
          inputMapping: { orderId: { source: 'payload', path: 'id' } },
        },
        {
          ...snapshot,
          business: {
            nodes: {
              start_1: {
                kind: 'start',
                inputSchema: [
                  { name: 'region', type: 'string', required: true },
                ],
              },
            },
          },
        },
      ),
    ).toThrow(BadRequestException);
  });

  it('rejects schedule static input that no longer satisfies required fields', () => {
    expect(() =>
      assertTriggerCompatible(
        'schedule',
        {
          cronExpression: '0 * * * *',
          staticInput: { orderId: '123' },
        },
        snapshot,
      ),
    ).toThrow(BadRequestException);
  });

  it('accepts a schedule whose static input covers required fields', () => {
    expect(() =>
      assertTriggerCompatible(
        'schedule',
        {
          cronExpression: '0 * * * *',
          staticInput: { orderId: '123', region: 'west' },
        },
        snapshot,
      ),
    ).not.toThrow();
  });

  it('accepts a null snapshot for workflows that have not been published', () => {
    expect(() => assertTriggerCompatible('manual', {}, null)).not.toThrow();
  });
});
