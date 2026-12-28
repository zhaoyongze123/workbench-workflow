import type { SchemaField } from '@workbench-workflow/contracts';
import type { AgentExecutionRequest } from './workbench.port.js';

export const AGENT_SYSTEM_PROMPT =
  '你是 Workbench Workflow 中某个 Agent 节点的执行体。请严格完成节点指令，并只输出一个 json 对象，不要输出 Markdown 代码块或额外解释。';

function sanitizeSchemaFieldsForPrompt(
  fields: SchemaField[],
): Array<Record<string, unknown>> {
  return fields.map((field) => ({
    name: field.name,
    ...(field.label ? { label: field.label } : {}),
    type: field.type,
    ...(field.required !== undefined ? { required: field.required } : {}),
    ...(field.description ? { description: field.description } : {}),
    ...(field.defaultValue !== undefined
      ? { defaultValue: field.defaultValue }
      : {}),
    ...(field.itemType ? { itemType: field.itemType } : {}),
    ...(field.fields && field.fields.length > 0
      ? { fields: sanitizeSchemaFieldsForPrompt(field.fields) }
      : {}),
  }));
}

/** 构造与具体平台无关的节点消息：指令 + 上游交接成果 + 显式输入 + 输出约定 */
export function buildAgentUserMessage(request: AgentExecutionRequest): string {
  const sections: string[] = ['[节点任务指令]', request.instruction.trim() || '请完成当前节点任务。'];

  if (request.upstreamHandoff && Object.keys(request.upstreamHandoff).length > 0) {
    sections.push(
      '',
      '[上游任务成果（自动接收）]',
      JSON.stringify(request.upstreamHandoff, null, 2),
    );
  }

  if (request.input && Object.keys(request.input).length > 0) {
    sections.push('', '[指定输入参数]', JSON.stringify(request.input, null, 2));
  }

  if (request.outputSchema && request.outputSchema.length > 0) {
    sections.push(
      '',
      '[输出约定]',
      JSON.stringify(sanitizeSchemaFieldsForPrompt(request.outputSchema), null, 2),
      '',
      '[执行与输出协议]',
      '1. 当前运行在 Workbench Workflow 后台自动化流程中，禁止向用户反问或等待人工交互确认；如遇缺少权限、无数据或工具调用失败，直接如实写入对应输出字段，禁止编造事实。',
      '2. 完成所有必要工具调用后，最终回复只输出一个合法的纯 JSON 对象，不要附带任何 JSON 之外的解释文字；字段名与数据类型严格匹配上述输出约定（number 不加引号，boolean 仅使用 true/false，必填字段不可省略）。',
      '3. 若因外部应用权限未授权（如 requires_authorization）、凭证失效或外部服务不可用等不可自动恢复的阻塞项导致无法完成本节点核心目标，请直接返回 {"_blocked": true, "_blockReason": "具体阻塞原因"}；工作流将在当前节点立即断点停机并通知管理员处理，解阻后可从当前节点继续执行。',
    );
  } else {
    sections.push(
      '',
      '[执行与输出协议]',
      '1. 当前运行在 Workbench Workflow 后台自动化流程中，禁止向用户反问或等待人工交互确认；如遇缺少权限、无数据或工具调用失败，直接如实写入结果，禁止编造事实。',
      '2. 最终回复只输出一个包含实际结果的合法纯 JSON 对象，不要附带任何 JSON 之外的解释文字。',
      '3. 若因外部应用权限未授权（如 requires_authorization）、凭证失效或外部服务不可用等不可自动恢复的阻塞项导致无法完成本节点核心目标，请直接返回 {"_blocked": true, "_blockReason": "具体阻塞原因"}；工作流将在当前节点立即断点停机并通知管理员处理，解阻后可从当前节点继续执行。',
    );
  }

  return sections.join('\n');
}

/** 解析 Agent 真实返回文本：优先解析 JSON 对象，无法解析时保留原始内容，不编造字段 */
export function parseAgentOutputText(content: string): Record<string, unknown> {
  const trimmed = content.trim();
  if (trimmed.length === 0) {
    return { data: '' };
  }
  const withoutFence = stripCodeFence(trimmed);
  const parsed = tryParseJson(withoutFence);
  if (parsed !== undefined) {
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { data: parsed };
  }
  const extracted = extractFirstJsonObject(withoutFence);
  if (extracted !== undefined) {
    return extracted;
  }
  return { data: trimmed };
}

function stripCodeFence(text: string): string {
  const match = text.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  return match ? match[1].trim() : text;
}

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function extractFirstJsonObject(text: string): Record<string, unknown> | undefined {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    return undefined;
  }
  const candidate = tryParseJson(text.slice(start, end + 1));
  if (candidate !== null && typeof candidate === 'object' && !Array.isArray(candidate)) {
    return candidate as Record<string, unknown>;
  }
  return undefined;
}
