import type { WorkbenchBusinessConfig } from './business.js';
import type { EditorCanvasDocument } from './canvas.js';

export interface WorkflowDefinitionPair {
  canvas: EditorCanvasDocument;
  business: WorkbenchBusinessConfig;
}

export interface TriggerDiffItem {
  name: string;
  type: string;
  enabled: boolean;
  config: Record<string, unknown>;
}

/**
 * 确定性序列化：忽略对象键顺序，用于结构对比与请求指纹计算。
 */
export function stableSerialize(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSerialize(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableSerialize(v)}`)
    .join(',')}}`;
}

const same = (a: unknown, b: unknown) =>
  stableSerialize(a) === stableSerialize(b);

/**
 * 比较两份工作流定义，生成人类与 Agent 均可直接阅读的变更摘要。
 * 忽略数据库 JSON 对象键顺序以及编辑器位置、缩放等布局信息。
 */
export function summarizePublishChanges(
  draft: WorkflowDefinitionPair,
  published: WorkflowDefinitionPair | null,
): string[] {
  if (!published) return ['首次发布，将创建第一个正式版本'];
  const changes: string[] = [];
  const before = new Map(published.canvas.nodes.map((node) => [node.id, node]));

  for (const node of draft.canvas.nodes) {
    const old = before.get(node.id);
    if (!old) {
      changes.push(`新增节点「${node.label}」`);
      continue;
    }
    before.delete(node.id);
    if (node.label !== old.label) {
      changes.push(`「${old.label}」改名为「${node.label}」`);
    }
    const details: string[] = [];
    if (old.kind !== node.kind || old.parentId !== node.parentId) {
      details.push('类型或层级');
    }
    const original = published.business.nodes[node.id];
    const current = draft.business.nodes[node.id];
    if (current?.kind === 'start' && original?.kind === 'start') {
      if (!same(original.inputSchema, current.inputSchema)) {
        details.push('开始输入字段');
      }
      if (original.businessIdentifierField !== current.businessIdentifierField) {
        details.push('业务标识');
      }
    } else if (current?.kind === 'agent' && original?.kind === 'agent') {
      const { agentCode, instruction, outputSchema, ...rest } = current;
      const {
        agentCode: code,
        instruction: text,
        outputSchema: schema,
        ...prev
      } = original;
      if (agentCode !== code) details.push('智能体引用');
      if (instruction !== text) details.push('指令');
      if (!same(outputSchema, schema)) details.push('输出字段');
      if (!same(rest, prev)) details.push('节点配置');
    } else if (!same(original, current)) {
      details.push('节点配置');
    }
    if (details.length) {
      changes.push(`「${node.label}」修改了${details.join('、')}`);
    }
  }
  for (const removed of before.values()) {
    changes.push(`删除节点「${removed.label}」`);
  }

  const edges = new Map(published.canvas.edges.map((edge) => [edge.id, edge]));
  let added = 0;
  let changed = 0;
  for (const edge of draft.canvas.edges) {
    const old = edges.get(edge.id);
    if (!old) {
      added += 1;
    } else if (
      old.source !== edge.source ||
      old.target !== edge.target ||
      old.sourceHandle !== edge.sourceHandle
    ) {
      changed += 1;
    }
    edges.delete(edge.id);
  }
  if (added) changes.push(`新增 ${added} 条连线`);
  if (changed) changes.push(`调整 ${changed} 条连线`);
  if (edges.size) changes.push(`删除 ${edges.size} 条连线`);

  return changes.length ? changes : ['与当前正式版本无变化'];
}

export function summarizeTriggerChanges(
  nextTriggers: TriggerDiffItem[],
  prevTriggers: TriggerDiffItem[],
): string[] {
  const changes: string[] = [];
  const prevByName = new Map(prevTriggers.map((t) => [t.name, t]));
  for (const next of nextTriggers) {
    const prev = prevByName.get(next.name);
    if (!prev) {
      changes.push(`新增触发器「${next.name}」（${next.type}）`);
      continue;
    }
    prevByName.delete(next.name);
    const diffs: string[] = [];
    if (prev.type !== next.type) diffs.push('类型');
    if (prev.enabled !== next.enabled) {
      diffs.push(next.enabled ? '启用' : '停用');
    }
    if (!same(prev.config, next.config)) diffs.push('配置');
    if (diffs.length > 0) {
      changes.push(`触发器「${next.name}」修改了${diffs.join('、')}`);
    }
  }
  for (const removed of prevByName.values()) {
    changes.push(`删除触发器「${removed.name}」`);
  }
  return changes;
}
