import type { EditorCanvasDocument } from './canvas.js';
import type { WorkbenchBusinessConfig } from './business.js';
import type { EntityId, SchemaField, SchemaFieldItemType, SchemaFieldType } from './schema.js';
import { WORKFLOW_INPUT_NAMESPACE, WORKFLOW_INPUT_ROOT } from './refs.js';

// ---------------------------------------------------------------------------
// 变量可见性分析：基于控制结构的数据流（支配关系 + 分支隔离 + 循环作用域），
// 不能仅用简单的“图上是否可达”判断，否则会把未执行分支、并行兄弟分支、
// 循环体内部以及尚未完成的汇聚输出错误地暴露为可用变量。
// ---------------------------------------------------------------------------

export interface VisibleVariable {
  /** Conductor 原生表达式，例如 ${agent_a.output.result} */
  token: string;
  source: 'workflowInput' | 'nodeOutput' | 'loopItem' | 'loopIndex';
  /** 输出字段所属节点；workflowInput 为空，loopItem/loopIndex 为所属 Loop 节点 */
  nodeId?: EntityId;
  nodeLabel: string;
  path: string[];
  type: SchemaFieldType | 'any';
  itemType?: SchemaFieldItemType;
  description?: string;
  required?: boolean;
}

export function flattenSchemaFields(
  schema: SchemaField[],
  prefix: string[] = [],
): Array<{
  path: string[];
  type: SchemaFieldType;
  itemType?: SchemaFieldItemType;
  description?: string;
  required?: boolean;
}> {
  const result: Array<{
    path: string[];
    type: SchemaFieldType;
    itemType?: SchemaFieldItemType;
    description?: string;
    required?: boolean;
  }> = [];

  for (const field of schema) {
    const path = [...prefix, field.name];
    result.push({
      path,
      type: field.type,
      itemType: field.itemType,
      description: field.description,
      required: field.required,
    });
    // 数组元素路径在 Conductor 表达式中需要索引，未验证前不暴露子字段，避免生成无效引用
    if (field.type === 'object' && field.fields && field.fields.length > 0) {
      result.push(...flattenSchemaFields(field.fields, path));
    }
  }

  return result;
}

function workflowInputVariables(business: WorkbenchBusinessConfig, startNodeId?: string): VisibleVariable[] {
  if (!startNodeId) return [];
  const config = business.nodes[startNodeId];
  if (!config || config.kind !== 'start') return [];
  return flattenSchemaFields(config.inputSchema).map((field) => ({
    token: `\${${WORKFLOW_INPUT_ROOT}.${WORKFLOW_INPUT_NAMESPACE}.${field.path.join('.')}}`,
    source: 'workflowInput' as const,
    nodeLabel: '工作流输入',
    path: field.path,
    type: field.type,
    itemType: field.itemType,
    description: field.description,
    required: field.required,
  }));
}

function nodeOutputVariables(
  nodeId: EntityId,
  nodeLabel: string,
  schema: SchemaField[] | undefined,
): VisibleVariable[] {
  if (!schema || schema.length === 0) return [];
  return flattenSchemaFields(schema).map((field) => ({
    token: `\${${nodeId}.output.${field.path.join('.')}}`,
    source: 'nodeOutput' as const,
    nodeId,
    nodeLabel,
    path: field.path,
    type: field.type,
    itemType: field.itemType,
    description: field.description,
    required: field.required,
  }));
}

function loopScopeVariables(
  canvas: EditorCanvasDocument,
  business: WorkbenchBusinessConfig,
  nodeId: EntityId,
): VisibleVariable[] {
  const variables: VisibleVariable[] = [];
  const byId = new Map(canvas.nodes.map((node) => [node.id, node]));
  const visited = new Set<EntityId>();

  let current = byId.get(nodeId)?.parentId;
  while (current && !visited.has(current)) {
    visited.add(current);
    const loopNode = byId.get(current);
    if (!loopNode) break;
    if (loopNode.kind === 'loop') {
      const config = business.nodes[loopNode.id];
      if (config?.kind === 'loop' && (config.mode === 'collection' || config.collection)) {
        variables.push({
          token: `\${${loopNode.id}.output.loopItem}`,
          source: 'loopItem',
          nodeId: loopNode.id,
          nodeLabel: loopNode.label,
          path: [],
          type: 'any',
          description: '集合遍历当前元素',
        });
      }
      variables.push({
        token: `\${${loopNode.id}.output.loopIndex}`,
        source: 'loopIndex',
        nodeId: loopNode.id,
        nodeLabel: loopNode.label,
        path: [],
        type: 'number',
        description: '当前轮次索引（0-based，原生 loopIndex）',
      });
    }
    current = loopNode.parentId;
  }

  return variables;
}

function isInsideLoop(nodeId: EntityId, loopNodeId: EntityId, canvas: EditorCanvasDocument): boolean {
  const byId = new Map(canvas.nodes.map((node) => [node.id, node]));
  const visited = new Set<EntityId>();
  let current = byId.get(nodeId)?.parentId;
  while (current && !visited.has(current)) {
    if (current === loopNodeId) return true;
    visited.add(current);
    current = byId.get(current)?.parentId;
  }
  return false;
}

function computeDominators(
  canvas: EditorCanvasDocument,
  startId: EntityId | undefined,
): { reachable: Set<EntityId>; dominators: Map<EntityId, Set<EntityId>> } {
  const reachable = new Set<EntityId>();
  const dominators = new Map<EntityId, Set<EntityId>>();
  if (!startId) return { reachable, dominators };

  const adjacency = new Map<EntityId, EntityId[]>();
  const predecessors = new Map<EntityId, EntityId[]>();
  for (const node of canvas.nodes) {
    adjacency.set(node.id, []);
    predecessors.set(node.id, []);
  }
  for (const edge of canvas.edges) {
    adjacency.get(edge.source)?.push(edge.target);
    predecessors.get(edge.target)?.push(edge.source);
  }

  const stack = [startId];
  reachable.add(startId);
  while (stack.length > 0) {
    const currentId = stack.pop()!;
    for (const next of adjacency.get(currentId) ?? []) {
      if (!reachable.has(next)) {
        reachable.add(next);
        stack.push(next);
      }
    }
  }

  const allReachable = new Set(reachable);
  for (const id of reachable) {
    dominators.set(id, id === startId ? new Set([startId]) : new Set(allReachable));
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const id of reachable) {
      if (id === startId) continue;
      const preds = (predecessors.get(id) ?? []).filter((pred) => reachable.has(pred));
      if (preds.length === 0) continue;
      let intersection: Set<EntityId> | null = null;
      for (const pred of preds) {
        const predDom = dominators.get(pred);
        if (!predDom) continue;
        if (intersection === null) {
          intersection = new Set(predDom);
        } else {
          for (const item of intersection) {
            if (!predDom.has(item)) intersection.delete(item);
          }
        }
      }
      const nextDom = new Set(intersection ?? []);
      nextDom.add(id);
      const prevDom = dominators.get(id)!;
      if (nextDom.size !== prevDom.size || [...nextDom].some((item) => !prevDom.has(item))) {
        dominators.set(id, nextDom);
        changed = true;
      }
    }
  }

  return { reachable, dominators };
}

function providerOutputSchema(
  business: WorkbenchBusinessConfig,
  nodeId: EntityId,
): SchemaField[] | undefined {
  const config = business.nodes[nodeId];
  if (!config) return undefined;
  switch (config.kind) {
    case 'agent':
    case 'join':
    case 'loop':
    case 'supervisor':
    case 'human':
      return config.outputSchema;
    default:
      return undefined;
  }
}

/**
 * 计算每个节点的可见变量列表。
 * 规则：
 * 1. Start 定义的流程输入在所有节点可见。
 * 2. 节点 P 的输出字段仅在其支配的后继节点可见（必经路径），由此实现分支隔离与汇聚取交集。
 * 3. 循环体节点额外可见其所属（及外层）Loop 的 loopItem / loopIndex，但不可见该 Loop 自身输出。
 * 4. 并行的兄弟分支、Join 之前的各分支输出，均不会泄漏到汇聚后的节点；需通过 Join 声明输出显式暴露。
 */
export function computeVariableVisibility(
  canvas: EditorCanvasDocument,
  business: WorkbenchBusinessConfig,
): Record<EntityId, VisibleVariable[]> {
  const startNode = canvas.nodes.find((node) => node.kind === 'start');
  const sharedInputs = workflowInputVariables(business, startNode?.id);
  const { reachable, dominators } = computeDominators(canvas, startNode?.id);
  const byId = new Map(canvas.nodes.map((node) => [node.id, node]));
  const result: Record<EntityId, VisibleVariable[]> = {};

  for (const node of canvas.nodes) {
    const variables: VisibleVariable[] = [...sharedInputs];

    if (reachable.has(node.id)) {
      const domSet = dominators.get(node.id) ?? new Set<EntityId>();
      for (const providerId of domSet) {
        if (providerId === node.id) continue;
        const providerNode = byId.get(providerId);
        if (!providerNode || providerNode.kind === 'start') continue;
        if (providerNode.kind === 'loop' && isInsideLoop(node.id, providerId, canvas)) {
          continue;
        }
        variables.push(
          ...nodeOutputVariables(
            providerId,
            providerNode.label,
            providerOutputSchema(business, providerId),
          ),
        );
      }

      variables.push(...loopScopeVariables(canvas, business, node.id));
    }

    result[node.id] = dedupeVariables(variables);
  }

  return result;
}

export function getVisibleVariablesForNode(
  canvas: EditorCanvasDocument,
  business: WorkbenchBusinessConfig,
  nodeId: EntityId,
): VisibleVariable[] {
  return computeVariableVisibility(canvas, business)[nodeId] ?? [];
}

function dedupeVariables(variables: VisibleVariable[]): VisibleVariable[] {
  const seen = new Set<string>();
  const result: VisibleVariable[] = [];
  for (const variable of variables) {
    if (seen.has(variable.token)) continue;
    seen.add(variable.token);
    result.push(variable);
  }
  return result;
}
