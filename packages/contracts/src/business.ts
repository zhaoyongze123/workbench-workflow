import { z } from 'zod';
import { editorCanvasDocumentSchema } from './canvas.js';
import {
  FIELD_NAME_PATTERN,
  entityIdSchema,
  jsonValueSchema,
  schemaFieldSchema,
  schemaFieldTypeSchema,
  validateValueAgainstSchema,
  type JsonValue,
  type SchemaField,
} from './schema.js';
import { conditionRuleSchema } from './refs.js';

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
    /** 是否自动接收直接上游节点的任务成果（默认 true，与指定输入 inputs 互补不覆盖） */
    inheritUpstream: z.boolean().optional(),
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

export const nodeOutputMappingSchema = z
  .object({
    name: z.string().regex(FIELD_NAME_PATTERN, '输出字段名不能包含点、空白、@ 或花括号'),
    label: z.string().max(80).optional(),
    type: schemaFieldTypeSchema.optional(),
    /** 来源值或变量表达式，例如 ${agent_a.output.summary} */
    value: templateValueSchema,
  })
  .strict();
export type NodeOutputMapping = z.infer<typeof nodeOutputMappingSchema>;

export const conditionBranchSchema = z
  .object({
    id: entityIdSchema,
    label: z.string().min(1).max(120),
    rule: conditionRuleSchema,
    /** 分支结果归一化映射：将该分支产出的字段统一写入条件节点输出，供汇合后下游引用 */
    outputMappings: z.array(nodeOutputMappingSchema).optional(),
  })
  .strict();
export type ConditionBranchConfig = z.infer<typeof conditionBranchSchema>;

export const conditionNodeConfigSchema = z
  .object({
    kind: z.literal(CONDITION_NODE_CONFIG_KIND),
    branches: z.array(conditionBranchSchema).min(1),
    /** 未匹配任何分支时的默认路径；画布上无 default 分支时可省略 */
    defaultBranchId: entityIdSchema.optional(),
    /** 汇合后统一对外暴露的归一化输出声明 */
    outputSchema: z.array(schemaFieldSchema).optional(),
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
    /** 汇聚输出映射：将各并行分支结果显式映射为 Join 输出字段，供下游节点引用 */
    outputMappings: z.array(nodeOutputMappingSchema).optional(),
    /** 汇聚后可被后续节点引用的声明输出 */
    outputSchema: z.array(schemaFieldSchema).optional(),
  })
  .strict();

export const loopVariableConfigSchema = z
  .object({
    name: z.string().regex(FIELD_NAME_PATTERN, '变量名不能包含点、空白、@ 或花括号'),
    label: z.string().max(80).optional(),
    type: schemaFieldTypeSchema,
    /** 进入第 1 轮前的初始值（支持字面量或上游可见变量表达式） */
    initialValue: templateValueSchema.optional(),
    /** 每轮结束后的更新来源（支持引用循环体内节点输出或循环变量） */
    updateValue: templateValueSchema.optional(),
  })
  .strict();
export type LoopVariableConfig = z.infer<typeof loopVariableConfigSchema>;

export const loopOutputMappingSchema = nodeOutputMappingSchema;
export type LoopOutputMapping = NodeOutputMapping;

export const loopNodeConfigSchema = z
  .object({
    kind: z.literal(LOOP_NODE_CONFIG_KIND),
    mode: z.enum(['condition', 'collection']),
    /** 集合遍历输入，必须是原生表达式或模板值（如 ${workflow.input.items} 或节点输出字段） */
    collection: z.string().min(1).optional(),
    /** 兼容旧版：继续循环条件（Conductor loopCondition 语义的 JavaScript 表达式） */
    condition: z.string().min(1).optional(),
    /** 结构化退出条件：满足即退出循环并进入下游（编译为 Conductor 原生 INLINE + DO_WHILE） */
    exitCondition: conditionRuleSchema.optional(),
    /** 条件循环达到最大次数仍未满足退出条件时的处理策略：默认 fail（终止并标记失败） */
    onMaxIterationsExceeded: z.enum(['fail', 'continue']).optional(),
    /** 跨轮次传递变量：初始值 + 每轮更新来源（编译为 Conductor 原生 SET_VARIABLE + workflow.variables） */
    variables: z.array(loopVariableConfigSchema).optional(),
    /** 将最后一轮有效结果映射为循环节点输出，供下游节点引用 */
    outputMappings: z.array(loopOutputMappingSchema).optional(),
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

export const humanNodeModeSchema = z.enum(['approval', 'input', 'action']);
export type HumanNodeMode = z.infer<typeof humanNodeModeSchema>;

export const humanNodeConfigSchema = z
  .object({
    kind: z.literal(HUMAN_NODE_CONFIG_KIND),
    /** 业务用途：approval（审批确认）| input（信息补充）| action（人工处理） */
    mode: humanNodeModeSchema.optional(),
    title: z.string().min(1),
    description: z.string().optional(),
    /** 业务层授权处理角色，Conductor 原生 HUMAN 任务不承载分配语义 */
    assigneeRoles: z.array(z.string().min(1)),
    /** 指定处理人员标识（Workbench 用户 ID / 账号） */
    assigneeUsers: z.array(z.string().min(1)).optional(),
    outputSchema: z.array(schemaFieldSchema).optional(),
  })
  .strict();

export const endOutputMappingSchema = z
  .object({
    label: z.string().max(80).optional(),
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
  const record = structuredClone(input as Record<string, JsonValue>);
  for (const field of inputSchema) {
    const value = record[field.name];
    if (value === undefined) {
      if (field.defaultValue !== undefined) {
        record[field.name] = structuredClone(field.defaultValue);
      } else if (field.required) {
        return { ok: false, message: `缺少必填输入字段: ${field.name}` };
      }
    }
    const resolved = record[field.name];
    if (resolved !== undefined) {
      const withDefaults = applyNestedDefaults(resolved, field);
      record[field.name] = withDefaults;
      const issues = validateValueAgainstSchema({ [field.name]: withDefaults }, [field]);
      if (issues.length > 0) {
        return {
          ok: false,
          message: `输入字段 ${issues[0].path.join('.')} ${issues[0].message}`,
        };
      }
    }
  }
  return { ok: true, value: record };
}

function applyNestedDefaults(value: JsonValue, field: SchemaField): JsonValue {
  if (field.type === 'object' && value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const result = { ...value };
    for (const nestedField of field.fields ?? []) {
      if (result[nestedField.name] === undefined && nestedField.defaultValue !== undefined) {
        result[nestedField.name] = structuredClone(nestedField.defaultValue);
      }
      if (result[nestedField.name] !== undefined) {
        result[nestedField.name] = applyNestedDefaults(result[nestedField.name], nestedField);
      }
    }
    return result;
  }
  if (field.type === 'array' && field.itemType === 'object' && Array.isArray(value)) {
    return value.map((item) =>
      item !== null && typeof item === 'object' && !Array.isArray(item)
        ? applyNestedDefaults(item, { name: field.name, type: 'object', fields: field.fields })
        : item,
    );
  }
  return value;
}
