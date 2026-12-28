// 仅用于提示用户检查大段输入，不推算模型 token 或改变实际发送内容。
const ADVISORY_BYTES = 32 * 1024

export function agentInputSizeHint(
  instruction: unknown,
  handoff: unknown,
  inputs: unknown
) {
  const bytes = new TextEncoder().encode(
    JSON.stringify([instruction, handoff, inputs])
  ).byteLength
  if (bytes < ADVISORY_BYTES) return null
  return `输入约 ${Math.round(bytes / 1024)} KB，已达 32 KB 提醒值。可关闭自动接收，只指定必要字段。此提示不会截断内容。`
}
