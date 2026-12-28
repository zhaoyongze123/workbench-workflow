import { ApiError } from '@/lib/api-client'
import { presentApiError } from '@/lib/error-presenter'

const suggestions: Record<string, string> = {
  MISSING_AGENT_CODE: '在节点的「执行 Agent」中选择自己有权限使用的智能体。',
  MISSING_INSTRUCTION: '写明要完成的任务和预期结果，输入 @ 选择要用的数据。',
  INVALID_VARIABLE_REFERENCE:
    '删除失效引用，用 @ 重新选择字段。跨分支取值请先在条件或汇聚节点配置输出。',
  INVALID_OUTPUT_SCHEMA:
    '检查输出字段的名称、类型和必填设置，可从试跑样本导入字段。',
  EMPTY_AGENT_OUTPUT_SCHEMA:
    '需要下游选取某个字段时，先添加输出字段或从试跑样本导入。',
  EMPTY_END_OUTPUTS: '在结束节点添加最终输出，用 @ 选择要交付的结果。',
  UNCONNECTED_CONDITION_BRANCH: '为每个分支连接后续步骤，包含兜底分支。',
  INCOMPATIBLE_CONDITION_TYPE: '核对比较值与字段类型，例如金额应使用数字。',
  PARALLEL_INSUFFICIENT_BRANCHES:
    '连接至少两条并行路径，再让它们汇入同一个汇聚节点。',
  MISSING_LOOP_COLLECTION: '在循环中选择列表类型的输入或上游输出。',
  MISSING_HUMAN_ASSIGNEE: '给人工节点指定有权处理任务的人员或角色。',
  INVALID_START_INPUT:
    '检查启动输入的必填项和类型。使用「试跑至此」时可在开始节点更新输入样本。',
  CONCURRENT_RUN_REJECTED:
    '请先在执行中心查看同一工作流的进行中任务，等待结束后再启动。',
}

export function workflowSuggestion(code: string) {
  return Object.prototype.hasOwnProperty.call(suggestions, code)
    ? suggestions[code]
    : undefined
}

export function workflowErrorMessage(error: unknown) {
  if (!(error instanceof ApiError))
    return error instanceof Error ? error.message : String(error)
  const { code, message } = presentApiError(error)
  return [message, workflowSuggestion(code)].filter(Boolean).join(' ')
}

export function failureSuggestion(
  reason?: string | null,
  status?: string | null
) {
  if (reason?.includes('输出不满足输出约定')) {
    return '对照步骤输出检查必填字段和数据类型，调整指令或输出约定后测试草稿。'
  }
  if (
    status === 'TIMED_OUT' ||
    reason?.includes('内未返回终态') ||
    reason?.startsWith('[TIMEOUT]')
  ) {
    return '先确认外部操作是否已完成，避免重复写入。检查智能体耗时和节点超时设置。'
  }
  if (
    /^\[(APP_UNAUTHORIZED|USER_FORBIDDEN|AUTH_EXPIRED)\]/.test(reason ?? '')
  ) {
    return '重新登录 Workbench，并确认当前账号和应用都有权限使用此智能体。'
  }
  if (reason?.startsWith('[CAPABILITY_UNSUPPORTED]')) {
    return '请管理员确认平台已开放该能力，再测试此节点。'
  }
  if (/^\[(NETWORK_ERROR|RATE_LIMITED|UPSTREAM_ERROR)\]/.test(reason ?? '')) {
    return '先核对外部操作记录。确认没有重复执行风险后，可稍后重试失败步骤。'
  }
}
