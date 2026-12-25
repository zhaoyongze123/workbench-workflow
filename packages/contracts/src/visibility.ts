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
  source: 'workflowInput' | 'nodeOutput' | 'loopItem' | 'loopIndex' | 'loopVariable';
  /** 输出字段所属节点；workflowInput 为空，loopItem/loopIndex/loopVariable 为所属 Loop 节点 */
  nodeId?: EntityId;
  nodeLabel: string;
  /** 字段业务展示名称（优先中文 label） */
  label?: string;
  path: string[];
  /** 与 path 等长的业务展示路径（缺失 label 时回退到对应段英文 name） */
  pathLabels?: string[];
  type: SchemaFieldType | 'any';
  itemType?: SchemaFieldItemType;
  description?: string;
  required?: boolean;
}

export function flattenSchemaFields(
  schema: SchemaField[],
  prefix: string[] = [],
  prefixLabels: string[] = [],
): Array<{
  label?: string;
  path: string[];
  pathLabels: string[];
  type: SchemaFieldType;
  itemType?: SchemaFieldItemType;
  description?: string;
  required?: boolean;
}> {
  const result: Array<{
    label?: string;
    path: string[];
    pathLabels: string[];
    type: SchemaFieldType;
    itemType?: SchemaFieldItemType;
    description?: string;
    required?: boolean;
  }> = [];

  for (const field of schema) {
    const trimmedLabel = field.label?.trim() || undefined;
    const path = [...prefix, field.name];
    const pathLabels = [...prefixLabels, trimmedLabel ?? field.name];
    result.push({
      ...(trimmedLabel ? { label: trimmedLabel } : {}),
      path,
      pathLabels,
      type: field.type,
      itemType: field.itemType,
      description: field.description,
      required: field.required,
    });
    // 数组元素路径在 Conductor 表达式中需要索引，未验证前不暴露子字段，避免生成无效引用
    if (field.type === 'object' && field.fields && field.fields.length > 0) {
      result.push(...flattenSchemaFields(field.fields, path, pathLabels));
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
    ...(field.label ? { label: field.label } : {}),
    path: field.path,
    pathLabels: field.pathLabels,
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
    ...(field.label ? { label: field.label } : {}),
    path: field.path,
    pathLabels: field.pathLabels,
    type: field.type,
    itemType: field.itemType,
    description: field.description,
    required: field.required,
  }));
}

function ownLoopScopeVariables(
  loopNode: EditorCanvasDocument['nodes'][number],
  business: WorkbenchBusinessConfig,
): VisibleVariable[] {
  const variables: VisibleVariable[] = [];
  const config = business.nodes[loopNode.id];
  if (config?.kind === 'loop' && config.variables && config.variables.length > 0) {
    for (const variable of config.variables) {
      const trimmedLabel = variable.label?.trim() || undefined;
      variables.push({
        token: `\${${loopNode.id}.vars.${variable.name}}`,
        source: 'loopVariable',
        nodeId: loopNode.id,
        nodeLabel: loopNode.label,
        ...(trimmedLabel ? { label: trimmedLabel } : {}),
        path: [variable.name],
        pathLabels: [trimmedLabel ?? variable.name],
        type: variable.type,
        description: trimmedLabel || variable.name,
      });
    }
  }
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
  return variables;
}

function loopScopeVariables(
  byId: Map<EntityId, EditorCanvasDocument['nodes'][number]>,
  business: WorkbenchBusinessConfig,
  nodeId: EntityId,
): VisibleVariable[] {
  const variables: VisibleVariable[] = [];
  const visited = new Set<EntityId>();

  let current = byId.get(nodeId)?.parentId;
  while (current && !visited.has(current)) {
    visited.add(current);
    const loopNode = byId.get(current);
    if (!loopNode) break;
    if (loopNode.kind === 'loop') {
      variables.push(...ownLoopScopeVariables(loopNode, business));
    }
    current = loopNode.parentId;
  }

  return variables;
}

function isInsideLoop(
  nodeId: EntityId,
  loopNodeId: EntityId,
  byId: Map<EntityId, EditorCanvasDocument['nodes'][number]>,
): boolean {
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

  // 循环体节点通过 parentId 归属 Loop 容器，画布上不连显式边；
  // 为每个 Loop 到其内部入口节点（无循环内前驱的子节点）建立虚拟控制流边，
  // 使循环体内部节点既能继承 Loop 上游变量和循环变量，也能在体内部按顺序传递输出，同时避免内部输出泄漏到 Loop 下游。
  for (const loopNode of canvas.nodes) {
    if (loopNode.kind !== 'loop') continue;
    const directChildren = canvas.nodes.filter((candidate) => candidate.parentId === loopNode.id);
    if (directChildren.length === 0) continue;
    const childIdSet = new Set(directChildren.map((child) => child.id));
    const entryChildren = directChildren.filter((child) => {
      const preds = predecessors.get(child.id) ?? [];
      return !preds.some((pred) => childIdSet.has(pred));
    });
    const targets = entryChildren.length > 0 ? entryChildren : [directChildren[0]];
    for (const child of targets) {
      adjacency.get(loopNode.id)?.push(child.id);
      predecessors.get(child.id)?.push(loopNode.id);
    }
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
  const reachablePreds = new Map<EntityId, EntityId[]>();
  for (const id of reachable) {
    dominators.set(id, id === startId ? new Set([startId]) : new Set(allReachable));
    reachablePreds.set(
      id,
      (predecessors.get(id) ?? []).filter((pred) => reachable.has(pred)),
    );
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const id of reachable) {
      if (id === startId) continue;
      const preds = reachablePreds.get(id) ?? [];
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
      const nextDom = intersection ?? new Set<EntityId>();
      nextDom.add(id);
      const prevDom = dominators.get(id)!;
      if (nextDom.size !== prevDom.size) {
        dominators.set(id, nextDom);
        changed = true;
      } else {
        let differs = false;
        for (const item of nextDom) {
          if (!prevDom.has(item)) {
            differs = true;
            break;
          }
        }
        if (differs) {
          dominators.set(id, nextDom);
          changed = true;
        }
      }
    }
  }

  return { reachable, dominators };
}

function mergeMappedOutputsWithSchema(
  outputMappings: Array<{ name: string; label?: string; type?: SchemaFieldType }> | undefined,
  outputSchema: SchemaField[] | undefined,
): SchemaField[] | undefined {
  const merged: SchemaField[] = [];
  const seen = new Set<string>();
  for (const mapping of outputMappings ?? []) {
    if (!mapping.name || seen.has(mapping.name)) continue;
    seen.add(mapping.name);
    const trimmedLabel = mapping.label?.trim() || undefined;
    merged.push({
      ...(trimmedLabel ? { label: trimmedLabel } : {}),
      name: mapping.name,
      type: mapping.type ?? 'string',
      description: trimmedLabel,
    });
  }
  for (const field of outputSchema ?? []) {
    if (seen.has(field.name)) continue;
    seen.add(field.name);
    merged.push(field);
  }
  return merged.length > 0 ? merged : undefined;
}

function providerOutputSchema(
  business: WorkbenchBusinessConfig,
  nodeId: EntityId,
): SchemaField[] | undefined {
  const config = business.nodes[nodeId];
  if (!config) return undefined;
  switch (config.kind) {
    case 'agent':
    case 'supervisor':
    case 'human':
      return config.outputSchema;
    case 'join':
      return mergeMappedOutputsWithSchema(config.outputMappings, config.outputSchema);
    case 'loop':
      return mergeMappedOutputsWithSchema(config.outputMappings, config.outputSchema);
    case 'condition': {
      const branchMappings = config.branches.flatMap((branch) => branch.outputMappings ?? []);
      return mergeMappedOutputsWithSchema(branchMappings, config.outputSchema);
    }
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

  // 预计算每个节点的输出变量，避免在下游节点循环中重复展开嵌套 Schema
  const outputsByNode = new Map<EntityId, VisibleVariable[]>();
  for (const node of canvas.nodes) {
    if (node.kind === 'start') continue;
    const vars = nodeOutputVariables(
      node.id,
      node.label,
      providerOutputSchema(business, node.id),
    );
    if (vars.length > 0) {
      outputsByNode.set(node.id, vars);
    }
  }

  const result: Record<EntityId, VisibleVariable[]> = {};

  for (const node of canvas.nodes) {
    const variables: VisibleVariable[] = [...sharedInputs];

    if (reachable.has(node.id)) {
      const domSet = dominators.get(node.id);
      if (domSet) {
        for (const providerId of domSet) {
          if (providerId === node.id) continue;
          const providerOutputs = outputsByNode.get(providerId);
          if (!providerOutputs) continue;
          const providerNode = byId.get(providerId);
          if (!providerNode) continue;
          if (providerNode.kind === 'loop' && isInsideLoop(node.id, providerId, byId)) {
            continue;
          }
          variables.push(...providerOutputs);
        }
      }

      if (node.parentId) {
        variables.push(...loopScopeVariables(byId, business, node.id));
      }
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

/**
 * 获取循环节点在「每轮结束时」可引用的全部变量（用于配置退出条件、跨轮变量更新来源与循环输出映射）：
 * 1. 循环体内部所有节点声明的结构化输出；
 * 2. 当前循环自身的跨轮变量、loopIndex（以及集合模式下的 loopItem）；
 * 3. 循环节点本身可见的上游变量与工作流输入。
 */
export function getLoopBodyVariables(
  canvas: EditorCanvasDocument,
  business: WorkbenchBusinessConfig,
  loopId: EntityId,
): VisibleVariable[] {
  const byId = new Map(canvas.nodes.map((node) => [node.id, node]));
  const loopNode = byId.get(loopId);
  if (!loopNode || loopNode.kind !== 'loop') {
    return getVisibleVariablesForNode(canvas, business, loopId);
  }

  const variables: VisibleVariable[] = [];

  for (const candidate of canvas.nodes) {
    if (candidate.id === loopId) continue;
    if (!isInsideLoop(candidate.id, loopId, byId)) continue;
    const schema = providerOutputSchema(business, candidate.id);
    if (schema && schema.length > 0) {
      variables.push(...nodeOutputVariables(candidate.id, candidate.label, schema));
    }
  }

  variables.push(...ownLoopScopeVariables(loopNode, business));
  variables.push(...getVisibleVariablesForNode(canvas, business, loopId));

  return dedupeVariables(variables);
}

/**
 * 获取并行汇聚（Join）节点可引用的各并行分支输出变量（用于可视化配置 Join 输出映射）：
 * 反向追溯汇入 Join 的所有分支节点（至对应 Parallel 节点为止），收集分支内节点的声明输出与上游可见变量。
 */
export function getJoinBranchVariables(
  canvas: EditorCanvasDocument,
  business: WorkbenchBusinessConfig,
  joinId: EntityId,
): VisibleVariable[] {
  const byId = new Map(canvas.nodes.map((node) => [node.id, node]));
  const joinNode = byId.get(joinId);
  if (!joinNode || joinNode.kind !== 'join') {
    return getVisibleVariablesForNode(canvas, business, joinId);
  }

  const incoming = new Map<EntityId, EntityId[]>();
  for (const node of canvas.nodes) incoming.set(node.id, []);
  for (const edge of canvas.edges) {
    incoming.get(edge.target)?.push(edge.source);
  }

  const branchNodeIds: EntityId[] = [];
  const visited = new Set<EntityId>([joinId]);
  const queue = [...(incoming.get(joinId) ?? [])];
  while (queue.length > 0) {
    const currentId = queue.shift()!;
    if (visited.has(currentId)) continue;
    visited.add(currentId);
    const currentNode = byId.get(currentId);
    if (!currentNode) continue;
    if (currentNode.kind === 'parallel' || currentNode.kind === 'start') {
      continue;
    }
    branchNodeIds.push(currentId);
    for (const pred of incoming.get(currentId) ?? []) {
      if (!visited.has(pred)) queue.push(pred);
    }
  }

  const variables: VisibleVariable[] = [];
  for (const candidateId of branchNodeIds) {
    const candidate = byId.get(candidateId);
    if (!candidate) continue;
    const schema = providerOutputSchema(business, candidate.id);
    if (schema && schema.length > 0) {
      variables.push(...nodeOutputVariables(candidate.id, candidate.label, schema));
    }
  }
  variables.push(...getVisibleVariablesForNode(canvas, business, joinId));
  return dedupeVariables(variables);
}

/**
 * 获取条件节点某条分支在分支末尾可引用的变量（用于配置条件分支结果归一化映射）：
 * 收集该分支路径上独有节点的输出，以及条件节点上游可见变量。
 */
export function getConditionBranchVariables(
  canvas: EditorCanvasDocument,
  business: WorkbenchBusinessConfig,
  conditionId: EntityId,
  branchId: EntityId,
): VisibleVariable[] {
  const byId = new Map(canvas.nodes.map((node) => [node.id, node]));
  const condNode = byId.get(conditionId);
  if (!condNode || condNode.kind !== 'condition') {
    return getVisibleVariablesForNode(canvas, business, conditionId);
  }

  const outgoing = new Map<EntityId, EditorCanvasDocument['edges']>();
  for (const node of canvas.nodes) outgoing.set(node.id, []);
  for (const edge of canvas.edges) outgoing.get(edge.source)?.push(edge);

  const condEdges = outgoing.get(conditionId) ?? [];
  const targetEdge = condEdges.find((edge) => edge.sourceHandle === branchId);
  const otherEdges = condEdges.filter((edge) => edge.sourceHandle !== branchId);

  const collectReachable = (starts: EntityId[]): Set<EntityId> => {
    const seen = new Set<EntityId>();
    const stack = [...starts];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const edge of outgoing.get(id) ?? []) {
        if (!seen.has(edge.target)) stack.push(edge.target);
      }
    }
    return seen;
  };

  const otherReachable = collectReachable(otherEdges.map((e) => e.target));
  const variables: VisibleVariable[] = [];

  if (targetEdge) {
    const queue = [targetEdge.target];
    const visited = new Set<EntityId>();
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (visited.has(id) || otherReachable.has(id)) continue;
      visited.add(id);
      const node = byId.get(id);
      if (!node || node.kind === 'end') continue;
      const schema = providerOutputSchema(business, node.id);
      if (schema && schema.length > 0) {
        variables.push(...nodeOutputVariables(node.id, node.label, schema));
      }
      for (const edge of outgoing.get(id) ?? []) {
        if (!visited.has(edge.target)) queue.push(edge.target);
      }
    }
  }

  variables.push(...getVisibleVariablesForNode(canvas, business, conditionId));
  return dedupeVariables(variables);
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
