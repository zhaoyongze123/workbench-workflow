import type { SchemaField } from '@workbench-workflow/contracts';
import type { AgentExecutionRequest } from './workbench.port.js';

export const AGENT_SYSTEM_PROMPT =
  '你是 Workbench Workflow 中某个 Agent 节点的执行体。请严格完成节点指令，并只输出一个 json 对象，不要输出 Markdown 代码块或额外解释。';

export interface AgentHumanOption {
  label: string;
  value: string;
  description?: string;
}

export interface AgentNeedHumanPayload {
  question: string;
  options: AgentHumanOption[];
  allowCustomInput: boolean;
  inputPlaceholder?: string;
}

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

export interface UpstreamArtifactHint {
  ref: string;
  fileName: string;
  mimeType?: string;
  sizeBytes?: number;
}

export function collectUpstreamArtifacts(
  ...sources: Array<Record<string, unknown> | undefined>
): UpstreamArtifactHint[] {
  const seen = new Set<string>();
  const results: UpstreamArtifactHint[] = [];

  const visit = (value: unknown, depth: number): void => {
    if (depth > 4 || !value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    const obj = value as Record<string, unknown>;
    if (Array.isArray(obj._artifacts)) {
      for (const entry of obj._artifacts) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const rec = entry as Record<string, unknown>;
        const ref = typeof rec.ref === 'string' ? rec.ref.trim() : '';
        const fileName =
          typeof rec.fileName === 'string' ? rec.fileName.trim() : '';
        if (!ref || !fileName || seen.has(ref)) continue;
        seen.add(ref);
        results.push({
          ref,
          fileName,
          ...(typeof rec.mimeType === 'string' && rec.mimeType
            ? { mimeType: rec.mimeType }
            : {}),
          ...(typeof rec.sizeBytes === 'number' && Number.isFinite(rec.sizeBytes)
            ? { sizeBytes: rec.sizeBytes }
            : {}),
        });
      }
    }
    for (const [key, child] of Object.entries(obj)) {
      if (key === '_artifacts') continue;
      visit(child, depth + 1);
    }
  };

  for (const src of sources) {
    visit(src, 0);
  }
  return results;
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

  const upstreamArtifacts = collectUpstreamArtifacts(
    request.upstreamHandoff,
    request.input,
  );
  if (upstreamArtifacts.length > 0) {
    sections.push(
      '',
      '[上游可用文件产物]',
      JSON.stringify(upstreamArtifacts, null, 2),
    );
  }

  const artifactProtocolLine =
    upstreamArtifacts.length > 0
      ? [
          '5. 若需读取或处理上述「上游可用文件产物」原件，请先使用 workbench_action_search 查找 workflow.fetchArtifact，并传入 {"refs": ["<ref>"]} 将文件原件拉取到当前沙箱后再读取，禁止凭空猜测文件路径。',
        ]
      : [];

  if (request.outputSchema && request.outputSchema.length > 0) {
    sections.push(
      '',
      '[输出约定]',
      JSON.stringify(sanitizeSchemaFieldsForPrompt(request.outputSchema), null, 2),
      '',
      '[执行与输出协议]',
      '1. 当前运行在 Workbench Workflow 后台自动化流程中，禁止在纯文本中反问或等待聊天窗口交互，严禁调用 request_user_input 等实时聊天交互工具；如遇工具调用失败或无数据，直接如实写入对应输出字段，禁止编造事实。',
      '2. 完成所有必要工具调用后，最终回复只输出一个合法的纯 JSON 对象，不要附带任何 JSON 之外的解释文字；字段名与数据类型严格匹配上述输出约定（number 不加引号，boolean 仅使用 true/false，必填字段不可省略）。',
      '3. 若因外部应用权限未授权（如 requires_authorization）、凭证失效或外部服务不可用等不可自动恢复的系统级阻塞项导致无法完成核心目标，请直接返回 {"_blocked": true, "_blockReason": "具体阻塞原因"}；工作流将在当前节点立即断点停机并通知管理员处理。',
      '4. 若遇到缺少关键业务信息、审批模板或必填字段缺失、多选一业务决策歧义或需人工确认下一步方向（而非系统故障/未授权），请不要编造数据，也禁止调用 request_user_input 工具，必须直接以纯 JSON 返回 {"_needHuman": true, "_question": "需要人工确认的具体问题与已有事实摘要", "_options": [{"label": "选项展示名", "value": "选项值"}], "_allowCustomInput": true, "_inputPlaceholder": "可选：补充说明或自定义指令"}；工作流将挂起当前节点并推送交互卡片，人工回复后将沿用同一会话继续完成本节点。',
      ...artifactProtocolLine,
    );
  } else {
    sections.push(
      '',
      '[执行与输出协议]',
      '1. 当前运行在 Workbench Workflow 后台自动化流程中，禁止在纯文本中反问或等待聊天窗口交互，严禁调用 request_user_input 等实时聊天交互工具；如遇工具调用失败或无数据，直接如实写入结果，禁止编造事实。',
      '2. 最终回复只输出一个包含实际结果的合法纯 JSON 对象，不要附带任何 JSON 之外的解释文字。',
      '3. 若因外部应用权限未授权（如 requires_authorization）、凭证失效或外部服务不可用等不可自动恢复的系统级阻塞项导致无法完成核心目标，请直接返回 {"_blocked": true, "_blockReason": "具体阻塞原因"}；工作流将在当前节点立即断点停机并通知管理员处理。',
      '4. 若遇到缺少关键业务信息、审批模板或必填字段缺失、多选一业务决策歧义或需人工确认下一步方向（而非系统故障/未授权），请不要编造数据，也禁止调用 request_user_input 工具，必须直接以纯 JSON 返回 {"_needHuman": true, "_question": "需要人工确认的具体问题与已有事实摘要", "_options": [{"label": "选项展示名", "value": "选项值"}], "_allowCustomInput": true, "_inputPlaceholder": "可选：补充说明或自定义指令"}；工作流将挂起当前节点并推送交互卡片，人工回复后将沿用同一会话继续完成本节点。',
      ...artifactProtocolLine,
    );
  }

  return sections.join('\n');
}

/** 解析 Agent 返回的人工确认请求（_needHuman）；非人工介入返回 null */
export function parseNeedHumanPayload(
  outputData: Record<string, unknown>,
): AgentNeedHumanPayload | null {
  if (outputData._needHuman !== true) return null;
  const rawQuestion =
    typeof outputData._question === 'string' ? outputData._question.trim() : '';
  const question =
    rawQuestion.slice(0, 2000) ||
    '当前节点缺少继续执行所需的业务信息或决策确认，请选择下一步处理方式或补充说明。';

  const options: AgentHumanOption[] = [];
  if (Array.isArray(outputData._options)) {
    for (const item of outputData._options) {
      if (options.length >= 6) break;
      if (typeof item === 'string') {
        const text = item.trim().slice(0, 120);
        if (text) options.push({ label: text, value: text });
      } else if (item && typeof item === 'object' && !Array.isArray(item)) {
        const obj = item as Record<string, unknown>;
        const rawLabel =
          typeof obj.label === 'string'
            ? obj.label.trim()
            : typeof obj.value === 'string'
              ? obj.value.trim()
              : '';
        const rawValue =
          typeof obj.value === 'string' ? obj.value.trim() : rawLabel;
        if (rawLabel && rawValue) {
          const desc =
            typeof obj.description === 'string' && obj.description.trim()
              ? obj.description.trim().slice(0, 200)
              : undefined;
          options.push({
            label: rawLabel.slice(0, 120),
            value: rawValue.slice(0, 120),
            ...(desc ? { description: desc } : {}),
          });
        }
      }
    }
  }

  const allowCustomInput =
    typeof outputData._allowCustomInput === 'boolean'
      ? outputData._allowCustomInput
      : true;
  const rawPlaceholder =
    typeof outputData._inputPlaceholder === 'string'
      ? outputData._inputPlaceholder.trim()
      : '';
  const inputPlaceholder = rawPlaceholder
    ? rawPlaceholder.slice(0, 200)
    : undefined;

  return {
    question,
    options,
    allowCustomInput: options.length === 0 ? true : allowCustomInput,
    ...(inputPlaceholder ? { inputPlaceholder } : {}),
  };
}

/** 构造同会话续聊消息：把人工选择与补充信息注入同一 conversationId */
export function buildHumanReplyMessage(params: {
  question: string;
  selectedOptionLabel?: string;
  selectedOptionValue?: string;
  customInput?: string;
  outputSchema?: SchemaField[];
}): string {
  const sections: string[] = [
    '[人工确认回复]',
    `针对上一轮提问「${params.question}」，人工已给出如下确认信息：`,
  ];

  if (params.selectedOptionLabel || params.selectedOptionValue) {
    const label = params.selectedOptionLabel ?? params.selectedOptionValue ?? '';
    const value = params.selectedOptionValue ?? label;
    sections.push(
      label === value
        ? `- 选择方案：${label}`
        : `- 选择方案：${label}（${value}）`,
    );
  }
  if (params.customInput?.trim()) {
    sections.push(`- 补充说明/自定义输入：${params.customInput.trim()}`);
  }

  sections.push(
    '',
    '请基于本会话已有上下文与上述人工确认结果继续完成本节点任务（无需重复查询已确认过的只读信息，除非需要补充新数据）。',
  );

  if (params.outputSchema && params.outputSchema.length > 0) {
    sections.push(
      '',
      '[输出约定]',
      JSON.stringify(sanitizeSchemaFieldsForPrompt(params.outputSchema), null, 2),
      '',
      '[执行与输出协议]',
      '1. 禁止调用 request_user_input 等实时聊天交互工具；完成任务后只输出一个合法纯 JSON 对象，字段名与类型严格匹配上述输出约定，不要附带额外解释文字。',
      '2. 若仍缺少其他关键业务信息或必填字段需要再次确认，禁止调用 request_user_input，必须再次以纯 JSON 返回 {"_needHuman": true, "_question": "...", "_options": [...], "_allowCustomInput": true}；若遇系统/权限硬阻塞，返回 {"_blocked": true, "_blockReason": "..."}。',
    );
  } else {
    sections.push(
      '',
      '[执行与输出协议]',
      '1. 禁止调用 request_user_input 等实时聊天交互工具；完成任务后只输出一个包含实际结果的合法纯 JSON 对象，不要附带额外解释文字。',
      '2. 若仍缺少其他关键业务信息或必填字段需要再次确认，禁止调用 request_user_input，必须再次以纯 JSON 返回 {"_needHuman": true, "_question": "...", "_options": [...], "_allowCustomInput": true}；若遇系统/权限硬阻塞，返回 {"_blocked": true, "_blockReason": "..."}。',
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
