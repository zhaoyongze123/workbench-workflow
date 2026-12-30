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

export const manualConfigSchema = z
  .object({ inputMapping: inputMappingSchema.optional() })
  .strict();
export const webhookConfigSchema = z
  .object({
    inputMapping: inputMappingSchema.optional(),
    secret: z.string().min(8).optional(),
  })
  .strict();
export const scheduleConfigSchema = z
  .object({
    cronExpression: z.string().min(1),
    zoneId: z.string().min(1).default('UTC'),
    inputMapping: inputMappingSchema.optional(),
    staticInput: z.record(z.string(), jsonValueSchema).default({}),
  })
  .strict();

const eventScalarSchema = z.union([z.string(), z.number().finite(), z.boolean()]);
export const eventFilterSchema = z.discriminatedUnion('op', [
  z.object({ field: z.string().min(1).max(128), op: z.literal('eq'), value: eventScalarSchema }).strict(),
  z.object({ field: z.string().min(1).max(128), op: z.literal('in'), value: z.array(eventScalarSchema).min(1).max(32) }).strict(),
  z.object({ field: z.string().min(1).max(128), op: z.literal('exists'), value: z.boolean() }).strict(),
]);

export const eventConfigSchema = z
  .object({
    sourceApp: z.string().min(1).max(128),
    eventKey: z.string().min(1).max(128),
    version: z.number().int().min(1).max(2147483647),
    filter: z.array(eventFilterSchema).max(12).optional(),
    inputMapping: inputMappingSchema.optional(),
    staticInput: z.record(z.string(), jsonValueSchema).default({}),
  })
  .strict();

/** 对发布或回滚目标快照复用触发器启用时的输入兼容性规则。 */
export function assertTriggerCompatible(
  type: TriggerType,
  rawConfig: Record<string, JsonValue>,
  snapshot: Pick<PublishedWorkflowSnapshot, 'canvas' | 'business'> | null,
  name?: string,
): void {
  const prefix = name ? `触发器「${name}」 ` : '';
  let config:
    | z.infer<typeof manualConfigSchema>
    | z.infer<typeof webhookConfigSchema>
    | z.infer<typeof scheduleConfigSchema>
    | z.infer<typeof eventConfigSchema>;
  try {
    config =
      type === 'schedule'
        ? scheduleConfigSchema.parse(rawConfig)
        : type === 'webhook'
          ? webhookConfigSchema.parse(rawConfig)
          : type === 'event'
            ? eventConfigSchema.parse(rawConfig)
            : manualConfigSchema.parse(rawConfig);
  } catch (error) {
    throw new BadRequestException({
      code: 'INVALID_TRIGGER_CONFIG',
      message: `${prefix}触发器配置不合法：${error instanceof Error ? error.message : String(error)}`,
    });
  }
  if (!snapshot) return;
  const start = snapshot.canvas.nodes.find((node) => node.kind === 'start');
  const startConfig = start ? snapshot.business.nodes[start.id] : undefined;
  if (!startConfig || startConfig.kind !== 'start') return;
  const fields: SchemaField[] = startConfig.inputSchema;
  const names = new Set(fields.map((field) => field.name));
  const mapping = 'inputMapping' in config ? config.inputMapping : undefined;
  const staticInput: Record<string, JsonValue> =
    'staticInput' in config &&
    config.staticInput &&
    typeof config.staticInput === 'object' &&
    !Array.isArray(config.staticInput)
      ? (config.staticInput as Record<string, JsonValue>)
      : {};
  const keys = new Set([
    ...Object.keys(mapping ?? {}),
    ...Object.keys(staticInput),
  ]);
  const unknown = [...keys].filter((key) => !names.has(key));
  if (unknown.length) {
    throw new BadRequestException({
      code: 'TRIGGER_INPUT_INCOMPATIBLE',
      message: `${prefix}触发器输入映射包含开始节点未声明字段: ${unknown.join(', ')}`,
    });
  }
  // 有映射时，未映射的必填字段不会自动透传。动态值留给启动时校验，常量在这里校验。
  if (!mapping && type !== 'schedule') return;
  const sample: Record<string, JsonValue> = { ...staticInput };
  const dynamic = new Set<string>();
  for (const [key, entry] of Object.entries(mapping ?? {})) {
    if (entry.source === 'literal') sample[key] = entry.value;
    else if (type !== 'schedule') dynamic.add(key);
    else
      throw new BadRequestException({
        code: 'TRIGGER_INPUT_INCOMPATIBLE',
        message: `${prefix}定时输入 ${key} 不能引用运行时数据`,
      });
  }
  const result = validateStartInput(
    sample,
    fields.filter((field) => !dynamic.has(field.name)),
  );
  if (!result.ok)
    throw new BadRequestException({
      code: 'TRIGGER_INPUT_INCOMPATIBLE',
      message: `${prefix}输入不满足开始节点约束：${result.message}`,
    });
}
