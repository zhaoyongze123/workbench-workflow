import { z } from 'zod';
import { FIELD_NAME_PATTERN, jsonValueSchema, type JsonValue } from './schema.js';

// ---------------------------------------------------------------------------
// 变量引用：稳定节点标识 + 字段路径，底层与 Conductor 原生 ${...} 表达式对齐
// ---------------------------------------------------------------------------

export const WORKFLOW_INPUT_ROOT = 'workflow';
export const WORKFLOW_INPUT_NAMESPACE = 'input';

export interface WorkflowInputRef {
  kind: 'workflowInput';
  path: string[];
}

export interface NodeOutputRef {
  kind: 'nodeOutput';
  nodeId: string;
  path: string[];
}

/** 集合遍历当前元素，仅在该 Loop 的 body 作用域内有效 */
export interface LoopItemRef {
  kind: 'loopItem';
  loopNodeId: string;
  path: string[];
}

/** 循环当前轮次（Conductor loopIndex 为 0-based），仅在该 Loop 的 body 作用域内有效 */
export interface LoopIndexRef {
  kind: 'loopIndex';
  loopNodeId: string;
}

export interface LiteralExpr {
  kind: 'literal';
  value: JsonValue;
}

export type StructuredValueRef =
  | WorkflowInputRef
  | NodeOutputRef
  | LoopItemRef
  | LoopIndexRef;

export type ValueExpr = LiteralExpr | StructuredValueRef;

const fieldPathSchema = z.array(z.string().regex(FIELD_NAME_PATTERN));

export const workflowInputRefSchema = z
  .object({
    kind: z.literal('workflowInput'),
    path: fieldPathSchema,
  })
  .strict();

export const nodeOutputRefSchema = z
  .object({
    kind: z.literal('nodeOutput'),
    nodeId: z.string().min(1),
    path: fieldPathSchema,
  })
  .strict();

export const loopItemRefSchema = z
  .object({
    kind: z.literal('loopItem'),
    loopNodeId: z.string().min(1),
    path: fieldPathSchema,
  })
  .strict();

export const loopIndexRefSchema = z
  .object({
    kind: z.literal('loopIndex'),
    loopNodeId: z.string().min(1),
  })
  .strict();

export const structuredValueRefSchema: z.ZodType<StructuredValueRef> = z.union([
  workflowInputRefSchema,
  nodeOutputRefSchema,
  loopItemRefSchema,
  loopIndexRefSchema,
]);

export const valueExprSchema: z.ZodType<ValueExpr> = z.union([
  z.object({ kind: z.literal('literal'), value: jsonValueSchema }).strict(),
  structuredValueRefSchema,
]);

/** 结构化引用编译为 Conductor 原生表达式，例如 `${agent_a.output.result}` */
export function compileStructuredRef(ref: StructuredValueRef): string {
  switch (ref.kind) {
    case 'workflowInput':
      return compileExpressionPath([WORKFLOW_INPUT_ROOT, WORKFLOW_INPUT_NAMESPACE, ...ref.path]);
    case 'nodeOutput':
      return compileExpressionPath([ref.nodeId, 'output', ...ref.path]);
    case 'loopItem':
      return compileExpressionPath([ref.loopNodeId, 'output', 'loopItem', ...ref.path]);
    case 'loopIndex':
      return compileExpressionPath([ref.loopNodeId, 'output', 'loopIndex']);
  }
}

export function compileValueExpr(expr: ValueExpr): JsonValue {
  if (expr.kind === 'literal') {
    return expr.value;
  }
  return compileStructuredRef(expr);
}

function compileExpressionPath(segments: string[]): string {
  return `\${${segments.join('.')}}`;
}

export type ParsedReferenceKind =
  | 'workflowInput'
  | 'nodeOutput'
  | 'loopItem'
  | 'loopIndex'
  | 'unknown';

export interface ParsedReference {
  /** 完整原生表达式，包含 ${} */
  raw: string;
  /** 括号内表达式，例如 agent_a.output.result */
  expression: string;
  kind: ParsedReferenceKind;
  /** 对 nodeOutput / loopItem / loopIndex 为节点标识 */
  nodeId?: string;
  /** 对 workflowInput，nodeId 为空 */
  path: string[];
}

const TEMPLATE_EXPRESSION_PATTERN = /\$\{([^}]+)\}/g;

export function parseReferenceExpression(expression: string, raw?: string): ParsedReference {
  const trimmed = expression.trim();
  const templateRaw = raw ?? `\${${trimmed}}`;
  const segments = trimmed.split('.').filter((segment) => segment.length > 0);

  if (
    segments.length >= 2 &&
    segments[0] === WORKFLOW_INPUT_ROOT &&
    segments[1] === WORKFLOW_INPUT_NAMESPACE
  ) {
    return {
      raw: templateRaw,
      expression: trimmed,
      kind: 'workflowInput',
      path: segments.slice(2),
    };
  }

  if (segments.length >= 3 && segments[1] === 'output') {
    const nodeId = segments[0];
    const rest = segments.slice(2);
    if (rest[0] === 'loopItem') {
      return {
        raw: templateRaw,
        expression: trimmed,
        kind: 'loopItem',
        nodeId,
        path: rest.slice(1),
      };
    }
    if (rest[0] === 'loopIndex') {
      return {
        raw: templateRaw,
        expression: trimmed,
        kind: 'loopIndex',
        nodeId,
        path: [],
      };
    }
    return {
      raw: templateRaw,
      expression: trimmed,
      kind: 'nodeOutput',
      nodeId,
      path: rest,
    };
  }

  return {
    raw: templateRaw,
    expression: trimmed,
    kind: 'unknown',
    path: segments,
  };
}

/** 从文本模板中提取所有原生 ${...} 引用 */
export function extractReferencesFromTemplate(template: string): ParsedReference[] {
  const refs: ParsedReference[] = [];
  const pattern = new RegExp(TEMPLATE_EXPRESSION_PATTERN.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(template)) !== null) {
    refs.push(parseReferenceExpression(match[1], match[0]));
  }
  return refs;
}

/** 递归提取任意模板值（字符串/数组/对象）中的原生引用 */
export function extractReferencesFromValue(value: unknown): ParsedReference[] {
  if (typeof value === 'string') {
    return extractReferencesFromTemplate(value);
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => extractReferencesFromValue(item));
  }
  if (value !== null && typeof value === 'object') {
    if ((value as { kind?: unknown }).kind !== undefined && isStructuredRefLike(value)) {
      return [parseReferenceExpression(compileStructuredRef(value as StructuredValueRef).slice(2, -1))];
    }
    return Object.values(value as Record<string, unknown>).flatMap((item) =>
      extractReferencesFromValue(item),
    );
  }
  return [];
}

function isStructuredRefLike(value: object): boolean {
  const kind = (value as { kind?: unknown }).kind;
  return (
    kind === 'workflowInput' ||
    kind === 'nodeOutput' ||
    kind === 'loopItem' ||
    kind === 'loopIndex'
  );
}

/** 模板值中引用必须是当前节点可见变量，返回不合法引用表达式 */
export function findInvalidReferences(
  value: unknown,
  allowedTokens: string[],
): string[] {
  const invalid: string[] = [];
  for (const ref of extractReferencesFromValue(value)) {
    if (!isReferenceAllowed(ref, allowedTokens)) {
      invalid.push(ref.raw);
    }
  }
  return Array.from(new Set(invalid));
}

export function isReferenceAllowed(ref: ParsedReference, allowedTokens: string[]): boolean {
  if (ref.kind === 'unknown') {
    return false;
  }
  return allowedTokens.some((token) => {
    const inner = token.startsWith('${') && token.endsWith('}') ? token.slice(2, -1) : token;
    return ref.expression === inner || ref.expression.startsWith(`${inner}.`);
  });
}

// ---------------------------------------------------------------------------
// 条件规则（结构化表达，发布时再编译为 Conductor 原生 evaluator 表达式）
// ---------------------------------------------------------------------------

export const comparisonOperatorSchema = z.enum([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'notContains',
  'isEmpty',
  'isNotEmpty',
  'in',
  'notIn',
]);
export type ComparisonOperator = z.infer<typeof comparisonOperatorSchema>;

export interface ConditionOperand {
  left: ValueExpr;
  operator: ComparisonOperator;
  right?: ValueExpr;
}

export interface ConditionRule {
  combinator: 'all' | 'any';
  conditions: ConditionOperand[];
}

const UNARY_OPERATORS: ReadonlySet<ComparisonOperator> = new Set(['isEmpty', 'isNotEmpty']);

export const conditionOperandSchema: z.ZodType<ConditionOperand> = z
  .object({
    left: valueExprSchema,
    operator: comparisonOperatorSchema,
    right: valueExprSchema.optional(),
  })
  .strict()
  .superRefine((operand, ctx) => {
    if (!UNARY_OPERATORS.has(operand.operator) && operand.right === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['right'],
        message: '该比较运算符必须提供右侧操作数',
      });
    }
    if (UNARY_OPERATORS.has(operand.operator) && operand.right !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['right'],
        message: '该比较运算符不接受右侧操作数',
      });
    }
  });

export const conditionRuleSchema: z.ZodType<ConditionRule> = z
  .object({
    combinator: z.enum(['all', 'any']),
    conditions: z.array(conditionOperandSchema).min(1),
  })
  .strict();
