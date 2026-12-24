/**
 * 风险分级调试确认状态（按当前浏览器调试会话生效）：
 * - 首次调用真实 Agent / 主管单步试跑时需显式确认外部副作用风险；
 * - 同一调试会话内重复试跑不再反复弹窗打断，仅在界面保留静默风险提示。
 */
const SESSION_KEY = 'workbench:confirmed-real-agent-test-run'

export function hasConfirmedRealTestRunInSession(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.sessionStorage.getItem(SESSION_KEY) === '1'
  } catch {
    return false
  }
}

export function markRealTestRunConfirmedInSession(): void {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.setItem(SESSION_KEY, '1')
  } catch {
    // 忽略受限环境
  }
}
