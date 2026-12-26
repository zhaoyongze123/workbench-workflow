import { z } from 'zod';

/** 字段名不允许包含空白、点、@、花括号，确保可以安全参与变量路径与模板 token */
export const FIELD_NAME_PATTERN = /^[^.\s{}@]+$/;

export const schemaFieldTypeSchema = z.enum([
  'string',
  'number',
  'boolean',
  'object',
  'array',
  'datetime',
  'file',
]);
export type SchemaFieldType = z.infer<typeof schemaFieldTypeSchema>;

export const schemaFieldItemTypeSchema = z.enum([
  'string',
  'number',
  'boolean',
  'object',
]);
export type SchemaFieldItemType = z.infer<typeof schemaFieldItemTypeSchema>;

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ])
);

export interface SchemaField {
  id?: string;
  /** 业务展示名称（中文，展示层优先使用，不参与 Conductor 表达式路径） */
  label?: string;
  name: string;
  type: SchemaFieldType;
  required?: boolean;
  description?: string;
  defaultValue?: JsonValue;
  itemType?: SchemaFieldItemType;
  fields?: SchemaField[];
}

export const schemaFieldSchema: z.ZodType<SchemaField> = z.lazy(() =>
  z
    .object({
      id: z.string().min(1).optional(),
      label: z.string().max(80).optional(),
      name: z.string().regex(FIELD_NAME_PATTERN, '字段名不能包含点、空白、@ 或花括号'),
      type: schemaFieldTypeSchema,
      required: z.boolean().optional(),
      description: z.string().optional(),
      defaultValue: jsonValueSchema.optional(),
      itemType: schemaFieldItemTypeSchema.optional(),
      fields: z.array(schemaFieldSchema).optional(),
    })
    .strict()
    .superRefine((field, ctx) => {
      if (field.type === 'array' && !field.itemType) {
        ctx.addIssue({
          code: 'custom',
          path: ['itemType'],
          message: '数组字段必须声明 itemType',
        });
      }
      if (field.type !== 'array' && field.itemType !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['itemType'],
          message: '仅数组字段可以声明 itemType',
        });
      }
      const allowNestedFields =
        field.type === 'object' ||
        (field.type === 'array' && field.itemType === 'object');
      if (field.fields !== undefined && !allowNestedFields) {
        ctx.addIssue({
          code: 'custom',
          path: ['fields'],
          message: '仅对象或对象数组字段可以声明嵌套字段',
        });
      }
    })
);

/**
 * 节点与连线 id 同时作为 Conductor taskReferenceName 与变量引用前缀，
 * 必须以字母开头且只包含字母、数字、下划线，避免与 `${workflow.input}` 等原生命名冲突。
 */
export const entityIdSchema = z
  .string()
  .min(1)
  .regex(/^[A-Za-z][A-Za-z0-9_]*$/, 'id 必须以字母开头且只包含字母、数字与下划线');
export type EntityId = z.infer<typeof entityIdSchema>;

export interface SchemaValidationIssue {
  path: string[];
  message: string;
}

/** 应用字段及其嵌套对象默认值，供定义校验和启动输入共用同一套规则。 */
export function applySchemaDefaults(field: SchemaField, value: JsonValue): JsonValue {
  if (
    field.type === 'object' &&
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value)
  ) {
    const result = { ...value };
    for (const nestedField of field.fields ?? []) {
      if (result[nestedField.name] === undefined && nestedField.defaultValue !== undefined) {
        result[nestedField.name] = structuredClone(nestedField.defaultValue);
      }
      if (result[nestedField.name] !== undefined) {
        result[nestedField.name] = applySchemaDefaults(nestedField, result[nestedField.name]);
      }
    }
    return result;
  }
  if (field.type === 'array' && field.itemType === 'object' && Array.isArray(value)) {
    return value.map((item) =>
      item !== null && typeof item === 'object' && !Array.isArray(item)
        ? applySchemaDefaults({ name: field.name, type: 'object', fields: field.fields }, item)
        : item,
    );
  }
  return value;
}

/** 按输出约定校验真实返回值；缺失必填字段或类型不符时返回问题列表，不做静默兜底 */
export function validateValueAgainstSchema(
  value: unknown,
  schema: SchemaField[],
  direction: 'input' | 'output' = 'output',
): SchemaValidationIssue[] {
  const issues: SchemaValidationIssue[] = [];
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return [{ path: [], message: `${direction === 'input' ? '输入' : '输出'}必须是 JSON 对象` }];
  }
  const record = value as Record<string, unknown>;
  for (const field of schema) {
    const fieldValue = record[field.name];
    if (fieldValue === undefined) {
      if (field.required) {
        issues.push({
          path: [field.name],
          message: `缺少必填${direction === 'input' ? '输入' : '输出'}字段`,
        });
      }
      continue;
    }
    validateFieldValue(fieldValue, field, [field.name], issues, direction);
  }
  return issues;
}

function validateFieldValue(
  fieldValue: unknown,
  field: SchemaField,
  path: string[],
  issues: SchemaValidationIssue[],
  direction: 'input' | 'output' = 'output',
): void {
  switch (field.type) {
    case 'string':
    case 'datetime':
    case 'file':
      if (typeof fieldValue !== 'string') {
        issues.push({ path, message: `期望 string，实际为 ${typeof fieldValue}` });
      }
      return;
    case 'number':
      if (typeof fieldValue !== 'number' || Number.isNaN(fieldValue)) {
        issues.push({ path, message: `期望 number，实际为 ${typeof fieldValue}` });
      }
      return;
    case 'boolean':
      if (typeof fieldValue !== 'boolean') {
        issues.push({ path, message: `期望 boolean，实际为 ${typeof fieldValue}` });
      }
      return;
    case 'object':
      if (fieldValue === null || typeof fieldValue !== 'object' || Array.isArray(fieldValue)) {
        issues.push({ path, message: '期望 object' });
        return;
      }
      if (field.fields && field.fields.length > 0) {
        const nested = validateValueAgainstSchema(fieldValue, field.fields, direction);
        for (const issue of nested) {
          issues.push({ path: [...path, ...issue.path], message: issue.message });
        }
      }
      return;
    case 'array': {
      if (!Array.isArray(fieldValue)) {
        issues.push({ path, message: '期望 array' });
        return;
      }
      const itemType = field.itemType ?? 'string';
      fieldValue.forEach((item, index) => {
        if (itemType === 'object') {
          if (item === null || typeof item !== 'object' || Array.isArray(item)) {
            issues.push({ path: [...path, String(index)], message: '数组元素期望 object' });
            return;
          }
          if (field.fields && field.fields.length > 0) {
            const nested = validateValueAgainstSchema(item, field.fields, direction);
            for (const issue of nested) {
              issues.push({ path: [...path, String(index), ...issue.path], message: issue.message });
            }
          }
          return;
        }
        if (typeof item !== itemType) {
          issues.push({
            path: [...path, String(index)],
            message: `数组元素期望 ${itemType}，实际为 ${typeof item}`,
          });
        }
      });
      return;
    }
  }
}

/** 用于输出约定编辑与发布前校验：字段名唯一且不能为空 */
export function validateSchemaDefinition(schema: SchemaField[]): SchemaValidationIssue[] {
  const issues: SchemaValidationIssue[] = [];
  const names = new Set<string>();
  for (const field of schema) {
    if (!field.name.trim()) {
      issues.push({ path: [field.name], message: '字段名不能为空' });
    } else if (!FIELD_NAME_PATTERN.test(field.name)) {
      issues.push({ path: [field.name], message: '字段名不能包含点、空白、@ 或花括号' });
    }
    if (names.has(field.name)) {
      issues.push({ path: [field.name], message: '字段名重复' });
    }
    names.add(field.name);
    if (field.defaultValue !== undefined) {
      const defaultIssues: SchemaValidationIssue[] = [];
      const defaultValue = applySchemaDefaults(field, field.defaultValue);
      validateFieldValue(defaultValue, field, [field.name], defaultIssues, 'input');
      issues.push(...defaultIssues.map((issue) => ({
        ...issue,
        message: `默认值不符合字段定义：${issue.message}`,
      })));
    }
    if (field.fields && field.fields.length > 0) {
      for (const issue of validateSchemaDefinition(field.fields)) {
        issues.push({ path: [field.name, ...issue.path], message: issue.message });
      }
    }
  }
  return issues;
}
