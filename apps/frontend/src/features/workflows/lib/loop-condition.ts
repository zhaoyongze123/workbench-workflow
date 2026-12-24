/**
 * 轻量循环继续条件辅助器（不重写引擎语义）：
 * 在用户选择单条常见条件（变量 + 运算符 + 目标值）时，安全映射为 Conductor loopCondition JS 表达式，
 * 并可无损解析回表单；遇到手写复杂表达式时返回 null，交由折叠高级表达式框原样透传。
 */

export type SimpleLoopOperator = 'eq' | 'neq' | 'lt' | 'lte' | 'gt' | 'gte'

export interface SimpleLoopCondition {
  /** 如 $.review_agent.output.score 或 $.workflow.input.flag */
  lhsPath: string
  operator: SimpleLoopOperator
  value: string
}

const OP_TO_JS: Record<SimpleLoopOperator, string> = {
  eq: '===',
  neq: '!==',
  lt: '<',
  lte: '<=',
  gt: '>',
  gte: '>=',
}

const JS_TO_OP: Record<string, SimpleLoopOperator> = {
  '===': 'eq',
  '==': 'eq',
  '!==': 'neq',
  '!=': 'neq',
  '<': 'lt',
  '<=': 'lte',
  '>': 'gt',
  '>=': 'gte',
}

/** 将 `${nodeId.output.field}` 转换为 Conductor loopCondition 可用的 `$.nodeId.output.field` */
export function tokenToConductorPath(token: string): string {
  const inner = token.startsWith('${') && token.endsWith('}')
    ? token.slice(2, -1)
    : token
  return inner.startsWith('$.') ? inner : `$.${inner}`
}

/** 将 `$.nodeId.output.field` 转回 `${nodeId.output.field}` */
export function conductorPathToToken(path: string): string {
  const inner = path.startsWith('$.') ? path.slice(2) : path
  return `\${${inner}}`
}

function serializeLiteral(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === 'true' || trimmed === 'false' || trimmed === 'null') {
    return trimmed
  }
  if (trimmed !== '' && /^-?\d+(\.\d+)?$/.test(trimmed)) {
    return trimmed
  }
  return JSON.stringify(raw)
}

function parseSerializedLiteral(jsLiteral: string): string {
  const trimmed = jsLiteral.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    try {
      const normalized = trimmed.startsWith("'")
        ? `"${trimmed.slice(1, -1).replace(/"/g, '\\"')}"`
        : trimmed
      return String(JSON.parse(normalized))
    } catch {
      return trimmed.slice(1, -1)
    }
  }
  return trimmed
}

export function buildSimpleLoopExpression(cond: SimpleLoopCondition): string {
  const lhs = cond.lhsPath.startsWith('$.') ? cond.lhsPath : `$.${cond.lhsPath}`
  const jsOp = OP_TO_JS[cond.operator]
  const rhs = serializeLiteral(cond.value)
  return `${lhs} ${jsOp} ${rhs}`
}

const SIMPLE_EXPR_REGEX =
  /^\s*(\$\.[A-Za-z0-9_.[\]'"-]+)\s*(===|!==|==|!=|<=|>=|<|>)\s*(.+?)\s*$/

export function parseSimpleLoopExpression(
  expression: string | undefined
): SimpleLoopCondition | null {
  if (!expression || !expression.trim()) return null
  const match = expression.match(SIMPLE_EXPR_REGEX)
  if (!match) return null
  const [, lhsPath, rawOp, rawRhs] = match
  const operator = JS_TO_OP[rawOp]
  if (!operator) return null
  // 含逻辑连接符或函数调用时不强行映射为单条简单规则
  if (/(&&|\|\||=>|\(|\)|;)/.test(rawRhs)) return null
  return {
    lhsPath,
    operator,
    value: parseSerializedLiteral(rawRhs),
  }
}
