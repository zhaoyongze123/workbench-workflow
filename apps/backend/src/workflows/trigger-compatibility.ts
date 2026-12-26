import { BadRequestException } from '@nestjs/common';
import {
  jsonValueSchema,
  validateStartInput,
  type JsonValue,
  type SchemaField,
} from '@workbench-workflow/contracts';
import { z } from 'zod';
import type {
  PublishedWorkflowSnapshot,
  TriggerType,
} from '../common/database/schema.js';

const inputMappingSchema = z.record(
  z.string().min(1),
  z.discriminatedUnion('source', [
    z
      .object({ source: z.literal('payload'), path: z.string().min(1) })
      .strict(),
    z.object({ source: z.literal('literal'), value: jsonValueSchema }).strict(),
  ]),
);

const manualConfigSchema = z
  .object({ inputMapping: inputMappingSchema.optional() })
  .strict();
const webhookConfigSchema = z
  .object({
    inputMapping: inputMappingSchema.optional(),
    secret: z.string().min(8).optional(),
  })
  .strict();
const scheduleConfigSchema = z
  .object({
    cronExpression: z.string().min(1),
    zoneId: z.string().min(1).default('UTC'),
    inputMapping: inputMappingSchema.optional(),
    staticInput: z.record(z.string(), jsonValueSchema).default({}),
  })
  .strict();

/** 对发布或回滚目标快照复用触发器启用时的输入兼容性规则。 */
export function assertTriggerCompatible(
  type: TriggerType,
  rawConfig: Record<string, JsonValue>,
  snapshot: Pick<PublishedWorkflowSnapshot, 'canvas' | 'business'> | null,
): void {
  let config:
    | z.infer<typeof manualConfigSchema>
    | z.infer<typeof webhookConfigSchema>
    | z.infer<typeof scheduleConfigSchema>;
  try {
    config =
      type === 'schedule'
        ? scheduleConfigSchema.parse(rawConfig)
        : type === 'webhook'
          ? webhookConfigSchema.parse(rawConfig)
          : manualConfigSchema.parse(rawConfig);
  } catch (error) {
    throw new BadRequestException({
      code: 'INVALID_TRIGGER_CONFIG',
      message: `触发器配置不合法：${error instanceof Error ? error.message : String(error)}`,
    });
  }
  if (!snapshot) return;
  const start = snapshot.canvas.nodes.find((node) => node.kind === 'start');
  const startConfig = start ? snapshot.business.nodes[start.id] : undefined;
  if (!startConfig || startConfig.kind !== 'start') return;
  const fields: SchemaField[] = startConfig.inputSchema;
  const names = new Set(fields.map((field) => field.name));
  const mapping = 'inputMapping' in config ? config.inputMapping : undefined;
  const keys = new Set([
    ...Object.keys(mapping ?? {}),
    ...(type === 'schedule' && 'staticInput' in config
      ? Object.keys(config.staticInput)
      : []),
  ]);
  const unknown = [...keys].filter((key) => !names.has(key));
  if (unknown.length) {
    throw new BadRequestException({
      code: 'TRIGGER_INPUT_INCOMPATIBLE',
      message: `触发器输入映射包含开始节点未声明字段: ${unknown.join(', ')}`,
    });
  }
  if (type === 'schedule' && 'staticInput' in config) {
    const sample: Record<string, JsonValue> = { ...config.staticInput };
    if (mapping) {
      for (const [key, entry] of Object.entries(mapping)) {
        if (entry.source === 'literal') sample[key] = entry.value;
      }
    }
    const result = validateStartInput(sample, fields);
    if (!result.ok) {
      throw new BadRequestException({
        code: 'TRIGGER_INPUT_INCOMPATIBLE',
        message: `定时触发静态输入不满足开始节点输入约束：${result.message}`,
      });
    }
  }
}
