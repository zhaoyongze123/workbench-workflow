/**
 * 变量技术标识（英文）自动生成与联动判断工具：
 * 用户默认只填写中文业务名称，系统自动生成合法、唯一的英文标识（^[a-zA-Z][a-zA-Z0-9_]*$），
 * 同时在用户手动修改技术标识后停止自动覆盖，保证既有引用稳定性。
 */

export const VALID_IDENTIFIER_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]*$/

const MAX_IDENTIFIER_LENGTH = 40

/** 常用企业工作流中文业务词典（按词长降序匹配） */
const ZH_TO_EN_TERMS: ReadonlyArray<[string, string]> = [
  ['审核意见', 'review_comment'],
  ['审核结果', 'review_result'],
  ['审核通过', 'approved'],
  ['是否通过', 'approved'],
  ['审批意见', 'approval_comment'],
  ['审批结果', 'approval_result'],
  ['最终报告', 'final_report'],
  ['最终结果', 'final_result'],
  ['最终报价', 'final_quote'],
  ['归因结论', 'attribution_conclusion'],
  ['分析结论', 'analysis_conclusion'],
  ['工作流', 'workflow'],
  ['业务日期', 'business_date'],
  ['创建时间', 'created_at'],
  ['更新时间', 'updated_at'],
  ['开始时间', 'start_time'],
  ['结束时间', 'end_time'],
  ['优先级', 'priority'],
  ['负责人', 'owner'],
  ['审核人', 'reviewer'],
  ['审批人', 'approver'],
  ['申请人', 'applicant'],
  ['终稿', 'final_draft'],
  ['日报', 'daily_report'],
  ['周报', 'weekly_report'],
  ['月报', 'monthly_report'],
  ['报告', 'report'],
  ['摘要', 'summary'],
  ['结论', 'conclusion'],
  ['归因', 'attribution'],
  ['指标', 'metrics'],
  ['原因', 'reason'],
  ['建议', 'suggestion'],
  ['风险', 'risk'],
  ['评分', 'score'],
  ['分数', 'score'],
  ['金额', 'amount'],
  ['数量', 'count'],
  ['列表', 'items'],
  ['清单', 'items'],
  ['状态', 'status'],
  ['标题', 'title'],
  ['主题', 'topic'],
  ['正文', 'content'],
  ['内容', 'content'],
  ['详情', 'detail'],
  ['日期', 'date'],
  ['时间', 'time'],
  ['文件', 'file'],
  ['附件', 'attachment'],
  ['客户', 'customer'],
  ['订单', 'order'],
  ['审核', 'review'],
  ['审批', 'approval'],
  ['备注', 'remark'],
  ['说明', 'description'],
  ['结果', 'result'],
  ['输出', 'output'],
  ['输入', 'input'],
  ['数据', 'data'],
  ['问题', 'issue'],
  ['方案', 'plan'],
  ['名称', 'name'],
  ['用户', 'user'],
  ['部门', 'department'],
  ['草稿', 'draft'],
  ['版本', 'version'],
  ['错误', 'error'],
  ['消息', 'message'],
  ['通知', 'notice'],
  ['链接', 'url'],
  ['网址', 'url'],
  ['邮件', 'email'],
  ['邮箱', 'email'],
  ['标签', 'tags'],
  ['分类', 'category'],
  ['类别', 'category'],
  ['类型', 'type'],
  ['报价', 'quote'],
  ['预算', 'budget'],
  ['合同', 'contract'],
  ['项目', 'project'],
  ['任务', 'task'],
  ['渠道', 'channel'],
  ['来源', 'source'],
  ['目录', 'catalog'],
  ['产品', 'product'],
  ['商品', 'product'],
  ['销量', 'sales'],
  ['营收', 'revenue'],
  ['利润', 'profit'],
  ['成本', 'cost'],
  ['调研', 'research'],
  ['分析', 'analysis'],
  ['汇总', 'summary'],
  ['评价', 'evaluation'],
  ['通过', 'passed'],
  ['驳回', 'rejected'],
  ['是否', 'is'],
]

const SORTED_ZH_TERMS = [...ZH_TO_EN_TERMS].sort(
  (a, b) => b[0].length - a[0].length
)

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function tokenizeBusinessLabel(rawLabel: string): string[] {
  const tokens: string[] = []
  let cursor = 0
  const text = rawLabel.trim()

  while (cursor < text.length) {
    // 1. 连续 ASCII 字母/数字词段
    const asciiMatch = /^[a-zA-Z0-9]+/.exec(text.slice(cursor))
    if (asciiMatch) {
      const normalized = asciiMatch[0]
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .toLowerCase()
      if (normalized) tokens.push(normalized)
      cursor += asciiMatch[0].length
      continue
    }

    // 2. 匹配中文词典
    const rest = text.slice(cursor)
    const matchedTerm = SORTED_ZH_TERMS.find(([zh]) => rest.startsWith(zh))
    if (matchedTerm) {
      tokens.push(matchedTerm[1])
      cursor += matchedTerm[0].length
      continue
    }

    // 3. 跳过未匹配字符或分隔符
    cursor += 1
  }

  return tokens
}

function sanitizeBaseIdentifier(raw: string, fallbackPrefix: string): string {
  let clean = raw
    .replace(/[^a-zA-Z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')

  if (!clean) return ''
  if (!/^[a-zA-Z]/.test(clean)) {
    clean = `${fallbackPrefix}_${clean}`
  }
  if (clean.length > MAX_IDENTIFIER_LENGTH) {
    clean = clean.slice(0, MAX_IDENTIFIER_LENGTH).replace(/_+$/g, '')
  }
  return VALID_IDENTIFIER_PATTERN.test(clean) ? clean : ''
}

export function ensureUniqueIdentifier(
  baseName: string,
  existingNames: Iterable<string>,
  fallbackPrefix = 'field'
): string {
  const used = new Set<string>()
  for (const name of existingNames) {
    const trimmed = name.trim()
    if (trimmed) used.add(trimmed)
  }

  const normalizedBase =
    sanitizeBaseIdentifier(baseName, fallbackPrefix) || fallbackPrefix

  if (normalizedBase === fallbackPrefix && !baseName.trim()) {
    let idx = 1
    while (used.has(`${fallbackPrefix}_${idx}`)) {
      idx += 1
    }
    return `${fallbackPrefix}_${idx}`
  }

  if (!used.has(normalizedBase)) {
    return normalizedBase
  }

  let suffix = 2
  while (used.has(`${normalizedBase}_${suffix}`)) {
    suffix += 1
  }
  return `${normalizedBase}_${suffix}`
}

/**
 * 根据中文业务名称生成合法、唯一的英文变量标识。
 * 无词典/英文词段命中时，自动退化为 `${fallbackPrefix}_1`、`${fallbackPrefix}_2`。
 */
export function generateFieldIdentifier(
  businessLabel: string,
  existingNames: Iterable<string> = [],
  fallbackPrefix = 'field'
): string {
  const tokens = tokenizeBusinessLabel(businessLabel)
  const dedupedTokens: string[] = []
  for (const token of tokens) {
    if (dedupedTokens[dedupedTokens.length - 1] !== token) {
      dedupedTokens.push(token)
    }
    if (dedupedTokens.length >= 3) break
  }

  const rawBase = dedupedTokens.join('_')
  const sanitized = sanitizeBaseIdentifier(rawBase, fallbackPrefix)

  if (!sanitized) {
    return ensureUniqueIdentifier('', existingNames, fallbackPrefix)
  }
  return ensureUniqueIdentifier(sanitized, existingNames, fallbackPrefix)
}

/**
 * 判断当前技术标识是否仍处于「随业务名称自动同步」状态：
 * - 若为空或默认占位 `${fallbackPrefix}_N` -> 允许联动
 * - 若等于上一版 `prevLabel` 自动生成的值（含 `_N` 去重后缀）-> 允许联动
 * - 一旦用户手动编辑过标识（或存量字段只有英文 `name` 无 `label`）-> 返回 false，绝不覆盖
 */
export function shouldAutoSyncIdentifier(params: {
  currentName: string
  prevLabel?: string
  fallbackPrefix?: string
}): boolean {
  const prefix = params.fallbackPrefix ?? 'field'
  const current = params.currentName.trim()
  if (!current) return true

  const placeholderRegex = new RegExp(`^${escapeRegExp(prefix)}_\\d+$`)
  if (placeholderRegex.test(current)) return true

  const prev = params.prevLabel?.trim()
  if (!prev) return false

  const expectedFromPrev = generateFieldIdentifier(prev, [], prefix)
  const syncedRegex = new RegExp(
    `^${escapeRegExp(expectedFromPrev)}(?:_\\d+)?$`
  )
  return syncedRegex.test(current)
}
