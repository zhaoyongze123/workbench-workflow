import { z } from 'zod';
import {
  businessConfigSchema,
  type WorkbenchBusinessConfig,
} from './business.js';
import {
  editorCanvasDocumentSchema,
  type EditorCanvasDocument,
} from './canvas.js';
import { jsonValueSchema, type JsonValue } from './schema.js';

export const WORKFLOW_EXPORT_FORMAT = 'workbench-workflow' as const;
export const WORKFLOW_EXPORT_SCHEMA_VERSION = 1 as const;
/** 导入工作流 JSON 的体积上限（2 MB） */
export const MAX_WORKFLOW_IMPORT_BYTES = 2 * 1024 * 1024;

export const exportTriggerTypeSchema = z.enum([
  'manual',
  'schedule',
  'webhook',
  'event',
]);
export type ExportTriggerType = z.infer<typeof exportTriggerTypeSchema>;

export const workflowExportTriggerSchema = z
  .object({
    name: z.string().trim().min(1, '触发器名称不能为空').max(200),
    type: exportTriggerTypeSchema,
    config: z.record(z.string(), jsonValueSchema).default({}),
  })
  .strict();
export type WorkflowExportTrigger = z.infer<typeof workflowExportTriggerSchema>;

export const workflowExportDocumentSchema = z
  .object({
    format: z
      .literal(WORKFLOW_EXPORT_FORMAT)
      .default(WORKFLOW_EXPORT_FORMAT),
    schemaVersion: z.literal(WORKFLOW_EXPORT_SCHEMA_VERSION),
    exportedAt: z.string().optional(),
    workflow: z
      .object({
        name: z.string().trim().min(1, '工作流名称不能为空').max(200),
        canvas: editorCanvasDocumentSchema,
        business: businessConfigSchema,
      })
      .strict(),
    triggers: z.array(workflowExportTriggerSchema).max(50).default([]),
  })
  .strict();
export type WorkflowExportDocument = z.infer<
  typeof workflowExportDocumentSchema
>;

export const workflowImportPayloadSchema = z.union([
  z
    .object({
      name: z.string().trim().min(1).max(200).optional(),
      definition: workflowExportDocumentSchema,
    })
    .strict(),
  workflowExportDocumentSchema,
]);
export type WorkflowImportPayload = z.infer<typeof workflowImportPayloadSchema>;

export interface WorkflowImportWarning {
  code:
    | 'TRIGGER_DISABLED_BY_DEFAULT'
    | 'TRIGGER_SECRET_REQUIRED'
    | 'MISSING_AGENT_REFERENCE'
    | 'UNVERIFIED_AGENT_REFERENCE'
    | 'DRAFT_VALIDATION_ISSUE';
  message: string;
  nodeId?: string;
}

const SENSITIVE_KEY_PATTERN =
  /^(secret|webhook[_-]?secret|signing[_-]?secret|token|access[_-]?token|refresh[_-]?token|api[_-]?key|apikey|password|passwd|authorization|auth|credential|credentials|private[_-]?key|cookie|headers)$/i;

function sanitizeJsonValue(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonValue(item));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, JsonValue> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) continue;
      out[key] = sanitizeJsonValue(entry);
    }
    return out;
  }
  return value;
}

/**
 * 清理触发器配置中的敏感信息（如 Webhook 密钥、Token、Header 凭证等），
 * 保留可复用的触发配置（如定时表达式、时区、输入映射、静态入参）。
 */
export function sanitizeTriggerConfigForTransfer(
  config: Record<string, unknown>,
): Record<string, JsonValue> {
  const sanitized: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(config)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) continue;
    const parsed = jsonValueSchema.safeParse(value);
    if (!parsed.success) continue;
    sanitized[key] = sanitizeJsonValue(parsed.data);
  }
  return sanitized;
}

/**
 * 构建可导出的工作流定义 JSON：
 * 仅包含画布、节点配置、连线、输入输出定义、变量引用与脱敏后的触发器配置；
 * 严格排除用户凭证、授权信息、运行记录、能力绑定与历史产物。
 */
export function buildWorkflowExportDocument(params: {
  name: string;
  canvas: EditorCanvasDocument;
  business: WorkbenchBusinessConfig;
  triggers?: Array<{
    name: string;
    type: ExportTriggerType;
    config: Record<string, unknown>;
  }>;
  exportedAt?: string;
}): WorkflowExportDocument {
  const safeCanvas = editorCanvasDocumentSchema.parse(params.canvas);
  const safeBusiness = businessConfigSchema.parse(params.business);
  const safeTriggers: WorkflowExportTrigger[] = (params.triggers ?? []).map(
    (trigger) => ({
      name: trigger.name.trim() || '触发器',
      type: trigger.type,
      config: sanitizeTriggerConfigForTransfer(trigger.config ?? {}),
    }),
  );

  return workflowExportDocumentSchema.parse({
    format: WORKFLOW_EXPORT_FORMAT,
    schemaVersion: WORKFLOW_EXPORT_SCHEMA_VERSION,
    exportedAt: params.exportedAt ?? new Date().toISOString(),
    workflow: {
      name: params.name.trim() || '未命名工作流',
      canvas: safeCanvas,
      business: safeBusiness,
    },
    triggers: safeTriggers,
  });
}

/**
 * 解析导入请求体，兼容直接提交导出的 JSON 文档或 `{ definition, name? }` 包装结构。
 */
export function parseWorkflowImportPayload(input: unknown):
  | {
      success: true;
      nameOverride?: string;
      definition: WorkflowExportDocument;
    }
  | {
      success: false;
      issues: string[];
    } {
  if (input !== null && typeof input === 'object' && 'definition' in input) {
    const wrapped = z
      .object({
        name: z.string().trim().min(1).max(200).optional(),
        definition: workflowExportDocumentSchema,
      })
      .strict()
      .safeParse(input);
    if (!wrapped.success) {
      return {
        success: false,
        issues: wrapped.error.issues.map((issue) =>
          issue.path.length > 0
            ? `${issue.path.join('.')}: ${issue.message}`
            : issue.message,
        ),
      };
    }
    return {
      success: true,
      nameOverride: wrapped.data.name,
      definition: wrapped.data.definition,
    };
  }

  const direct = workflowExportDocumentSchema.safeParse(input);
  if (!direct.success) {
    return {
      success: false,
      issues: direct.error.issues.map((issue) =>
        issue.path.length > 0
          ? `${issue.path.join('.')}: ${issue.message}`
          : issue.message,
      ),
    };
  }
  return {
    success: true,
    definition: direct.data,
  };
}

export interface ReferencedAgentEntry {
  nodeId: string;
  agentCode: string;
}

/** 提取工作流定义中引用的全部 Agent 标识，用于导入后检查资源可用性 */
export function collectReferencedAgentCodes(
  business: WorkbenchBusinessConfig,
): ReferencedAgentEntry[] {
  const entries: ReferencedAgentEntry[] = [];
  for (const [nodeId, config] of Object.entries(business.nodes)) {
    if (config.kind === 'agent' && config.agentCode.trim().length > 0) {
      entries.push({ nodeId, agentCode: config.agentCode.trim() });
    } else if (config.kind === 'supervisor') {
      for (const code of config.allowedAgents) {
        if (code.trim().length > 0) {
          entries.push({ nodeId, agentCode: code.trim() });
        }
      }
    }
  }
  return entries;
}
