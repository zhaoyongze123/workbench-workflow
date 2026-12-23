import { z } from 'zod';
import { editorCanvasDocumentSchema } from './canvas.js';
import {
  FIELD_NAME_PATTERN,
  entityIdSchema,
  jsonValueSchema,
  schemaFieldSchema,
  type JsonValue,
  type SchemaField,
} from './schema.js';
import { conditionRuleSchema, type ConditionRule } from './refs.js';

// ---------------------------------------------------------------------------
// Workbench 业务配置：仅保存产品差异所需的配置，不重复 Conductor 通用流程语义。
// 按稳定节点标识索引，与画布节点一一对应。
// ---------------------------------------------------------------------------

const START_NODE_CONFIG_KIND = 'start';
const AGENT_NODE_CONFIG_KIND = 'agent';
const CONDITION_NODE_CONFIG_KIND = 'condition';
const PARALLEL_NODE_CONFIG_KIND = 'parallel';
const JOIN_NODE_CONFIG_KIND = 'join';
const LOOP_NODE_CONFIG_KIND = 'loop';
const SUPERVISOR_NODE_CONFIG_KIND = 'supervisor';
const HUMAN_NODE_CONFIG_KIND = 'human';
const END_NODE_CONFIG_KIND = 'end';

export const startNodeConfigSchema = z
  .object({
    kind: z.literal(START_NODE_CONFIG_KIND),
    /** 统一输入定义；手动、定时、事件、外部调用四种触发方式共用 */
    inputSchema: z.array(schemaFieldSchema),
  })
  .strict();

/** 原样透传到 Conductor inputParameters 的嵌套字面量/模板值 */
export const templateValueSchema: z.ZodType<JsonValue> = jsonValueSchema;
export type TemplateValue = JsonValue;

export const agentNodeConfigSchema = z
  .object({
    kind: z.literal(AGENT_NODE_CONFIG_KIND),
    /** Workbench Agent 标识（agentCode）；草稿允许暂空，发布时必须填写 */
    agentCode: z.string(),
    /** 任务指令，支持内嵌 Conductor 原生 ${...} 变量表达式；草稿允许暂空，发布时必须填写 */
    instruction: z.string(),
    /** 显式输入映射，值可包含原生 ${...} 变量表达式 */
    inputs: z.record(z.string().regex(FIELD_NAME_PATTERN), templateValueSchema).optional(),
    /** 仅声明需要被后续节点、条件或循环引用的输出字段，不声明则不暴露变量 */
    outputSchema: z.array(schemaFieldSchema).optional(),
    /** 会话策略：默认按节点执行隔离，同一次 Run 复用需显式配置 */
    session: z.enum(['isolated', 'run']).optional(),
    /** 执行策略覆盖，未配置时使用 Conductor TaskDef 默认重试与超时 */
    execution: z
      .object({
        retryCount: z.number().int().min(0).optional(),
        timeoutSeconds: z.number().int().min(1).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const conditionBranchSchema = z
  .object({
    id: entityIdSchema,
    label: z.string().min(1).max(120),
    rule: conditionRuleSchema,
  })
  .strict();
export type ConditionBranchConfig = z.infer<typeof conditionBranchSchema>;

export const conditionNodeConfigSchema = z
  .object({
    kind: z.literal(CONDITION_NODE_CONFIG_KIND),
    branches: z.array(conditionBranchSchema).min(1),
    /** 未匹配任何分支时的默认路径；画布上无 default 分支时可省略 */
    defaultBranchId: entityIdSchema.optional(),
  })
  .strict();

export const parallelNodeConfigSchema = z
  .object({
    kind: z.literal(PARALLEL_NODE_CONFIG_KIND),
  })
  .strict();

export const joinNodeConfigSchema = z
  .object({
    kind: z.literal(JOIN_NODE_CONFIG_KIND),
    /** 业务汇合规则：等待全部分支，或任一分支满足后继续（由编译层转换为原生 joinMode） */
    waitFor: z.enum(['all', 'any']).optional(),
    /** 汇聚后可被后续节点引用的声明输出 */
    outputSchema: z.array(schemaFieldSchema).optional(),
  })
  .strict();

export const loopNodeConfigSchema = z
  .object({
    kind: z.literal(LOOP_NODE_CONFIG_KIND),
    mode: z.enum(['condition', 'collection']),
    /** 集合遍历输入，必须是原生表达式或模板值（如 ${workflow.input.items} 或节点输出字段） */
    collection: z.string().min(1).optional(),
    /** 退出条件（Conductor loopCondition 语义的 JavaScript 表达式） */
    condition: z.string().min(1).optional(),
    /** 产品要求的次数边界，编译时与 loopCondition 合并 */
    maxIterations: z.number().int().min(1).max(1000),
    outputSchema: z.array(schemaFieldSchema).optional(),
  })
  .strict();

export const supervisorNodeConfigSchema = z
  .object({
    kind: z.literal(SUPERVISOR_NODE_CONFIG_KIND),
    goal: z.string().min(1),
    allowedAgents: z.array(z.string().min(1)).min(1),
    maxSteps: z.number().int().min(1).max(100),
    outputSchema: z.array(schemaFieldSchema).optional(),
  })
  .strict();

export const humanNodeConfigSchema = z
  .object({
    kind: z.literal(HUMAN_NODE_CONFIG_KIND),
    title: z.string().min(1),
    description: z.string().optional(),
    /** 业务层授权处理角色/人员，Conductor 原生 HUMAN 任务不承载分配语义 */
    assigneeRoles: z.array(z.string().min(1)).min(1),
    outputSchema: z.array(schemaFieldSchema).optional(),
  })
  .strict();

export const endOutputMappingSchema = z
  .object({
    name: z.string().regex(FIELD_NAME_PATTERN, '输出字段名不能包含点、空白、@ 或花括号'),
    /** 原生表达式或模板字符串，例如 ${agent_b.output.answer} */
    value: z.union([z.string().min(1), templateValueSchema]),
  })
  .strict();
export type EndOutputMapping = z.infer<typeof endOutputMappingSchema>;

export const endNodeConfigSchema = z
  .object({
    kind: z.literal(END_NODE_CONFIG_KIND),
    outputs: z.array(endOutputMappingSchema),
  })
  .strict();

export const businessNodeConfigSchema = z.discriminatedUnion('kind', [
  startNodeConfigSchema,
  agentNodeConfigSchema,
  conditionNodeConfigSchema,
  parallelNodeConfigSchema,
  joinNodeConfigSchema,
  loopNodeConfigSchema,
  supervisorNodeConfigSchema,
  humanNodeConfigSchema,
  endNodeConfigSchema,
]);
export type BusinessNodeConfig = z.infer<typeof businessNodeConfigSchema>;

export const businessConfigSchema = z
  .object({
    nodes: z.record(entityIdSchema, businessNodeConfigSchema),
  })
  .strict();
export type WorkbenchBusinessConfig = z.infer<typeof businessConfigSchema>;

export const workflowDraftSchema = z
  .object({
    canvas: editorCanvasDocumentSchema,
    business: businessConfigSchema,
  })
  .strict();
export type WorkflowDraft = z.infer<typeof workflowDraftSchema>;

export interface StartInputDefaults {
  [fieldName: string]: JsonValue;
}

export function getStartInputSchema(
  business: WorkbenchBusinessConfig,
  startNodeId: string,
): SchemaField[] {
  const config = business.nodes[startNodeId];
  return config?.kind === 'start' ? config.inputSchema : [];
}

/** 按 Start 输入约定校验真实启动输入，缺失必填或不合法时不正式受理 */
export function validateStartInput(
  input: unknown,
  inputSchema: SchemaField[],
): { ok: true; value: Record<string, JsonValue> } | { ok: false; message: string } {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, message: '启动输入必须是 JSON 对象' };
  }
  const record = input as Record<string, JsonValue>;
  for (const field of inputSchema) {
    const value = record[field.name];
    if (value === undefined) {
      if (field.required) {
        return { ok: false, message: `缺少必填输入字段: ${field.name}` };
      }
      if (field.defaultValue !== undefined) {
        record[field.name] = field.defaultValue;
      }
      continue;
    }
    const typeOk = checkPrimitiveOrComplexType(value, field.type);
    if (!typeOk) {
      return { ok: false, message: `输入字段 ${field.name} 期望类型 ${field.type}` };
    }
  }
  return { ok: true, value: record };
}

function checkPrimitiveOrComplexType(value: JsonValue, type: SchemaField['type']): boolean {
  switch (type) {
    case 'string':
    case 'datetime':
    case 'file':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && !Number.isNaN(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value);
    case 'array':
      return Array.isArray(value);
  }
}
