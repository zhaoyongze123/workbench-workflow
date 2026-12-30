import { z } from 'zod';
import {
  businessConfigSchema,
  conditionBranchSchema,
  endOutputMappingSchema,
  humanNodeModeSchema,
  loopNodeConfigSchema,
  nodeOutputMappingSchema,
  templateValueSchema,
  type BusinessNodeConfig,
  type WorkbenchBusinessConfig,
} from './business.js';
import {
  editorCanvasDocumentSchema,
  type CanvasEdge,
  type CanvasNode,
  type EditorCanvasDocument,
} from './canvas.js';
import {
  FIELD_NAME_PATTERN,
  entityIdSchema,
  jsonValueSchema,
  schemaFieldSchema,
  type JsonValue,
} from './schema.js';

// ---------------------------------------------------------------------------
// 声明式 WorkflowBlueprint：面向 AI Agent 的极简单一事实源契约。
// Agent 无需手写 x/y 坐标、edge.id 或重复的 canvas/business 双份结构，
// 由契约层自动展开、补全起止节点与连线并执行分层自动排版。
// ---------------------------------------------------------------------------

export const blueprintEdgeSchema = z
  .object({
    from: entityIdSchema,
    to: entityIdSchema,
    handle: z.string().min(1).optional(),
  })
  .strict();
export type BlueprintEdge = z.infer<typeof blueprintEdgeSchema>;

export const blueprintTriggerSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    type: z.enum(['manual', 'schedule', 'webhook', 'event']),
    enabled: z.boolean().optional(),
    config: z.record(z.string(), jsonValueSchema).default({}),
  })
  .strict();
export type BlueprintTrigger = z.infer<typeof blueprintTriggerSchema>;

export const blueprintStartSchema = z
  .object({
    id: entityIdSchema.optional(),
    label: z.string().min(1).max(120).optional(),
    inputSchema: z.array(schemaFieldSchema).default([]),
    businessIdentifierField: z.string().regex(FIELD_NAME_PATTERN).optional(),
  })
  .strict();
export type BlueprintStart = z.infer<typeof blueprintStartSchema>;

export const blueprintStartPatchSchema = z
  .object({
    id: entityIdSchema.optional(),
    label: z.string().min(1).max(120).optional(),
    inputSchema: z.array(schemaFieldSchema).optional(),
    businessIdentifierField: z.string().regex(FIELD_NAME_PATTERN).optional(),
  })
  .strict();

export const blueprintEndSchema = z
  .object({
    id: entityIdSchema.optional(),
    label: z.string().min(1).max(120).optional(),
    outputs: z.array(endOutputMappingSchema).default([]),
  })
  .strict();
export type BlueprintEnd = z.infer<typeof blueprintEndSchema>;

export const blueprintEndPatchSchema = z
  .object({
    id: entityIdSchema.optional(),
    label: z.string().min(1).max(120).optional(),
    outputs: z.array(endOutputMappingSchema).optional(),
  })
  .strict();

const blueprintBaseNodeFields = {
  id: entityIdSchema,
  label: z.string().min(1).max(120),
  parentId: entityIdSchema.optional(),
};

export const blueprintAgentNodeSchema = z
  .object({
    ...blueprintBaseNodeFields,
    kind: z.literal('agent'),
    agentCode: z.string().default(''),
    instruction: z.string().default(''),
    inheritUpstream: z.boolean().optional(),
    inputs: z.record(z.string().regex(FIELD_NAME_PATTERN), templateValueSchema).optional(),
    outputSchema: z.array(schemaFieldSchema).optional(),
    session: z.enum(['isolated', 'run']).optional(),
    execution: z
      .object({
        retryCount: z.number().int().min(0).optional(),
        timeoutSeconds: z.number().int().min(1).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const blueprintConditionNodeSchema = z
  .object({
    ...blueprintBaseNodeFields,
    kind: z.literal('condition'),
    branches: z.array(conditionBranchSchema).min(1),
    defaultBranchId: entityIdSchema.optional(),
    outputSchema: z.array(schemaFieldSchema).optional(),
  })
  .strict();

export const blueprintParallelNodeSchema = z
  .object({
    ...blueprintBaseNodeFields,
    kind: z.literal('parallel'),
  })
  .strict();

export const blueprintJoinNodeSchema = z
  .object({
    ...blueprintBaseNodeFields,
    kind: z.literal('join'),
    waitFor: z.enum(['all', 'any']).optional(),
    outputMappings: z.array(nodeOutputMappingSchema).optional(),
    outputSchema: z.array(schemaFieldSchema).optional(),
  })
  .strict();

export const blueprintSupervisorNodeSchema = z
  .object({
    ...blueprintBaseNodeFields,
    kind: z.literal('supervisor'),
    goal: z.string().min(1),
    allowedAgents: z.array(z.string().min(1)).min(1),
    maxSteps: z.number().int().min(1).max(100),
    outputSchema: z.array(schemaFieldSchema).optional(),
  })
  .strict();

export const blueprintHumanNodeSchema = z
  .object({
    ...blueprintBaseNodeFields,
    kind: z.literal('human'),
    mode: humanNodeModeSchema.optional(),
    title: z.string().min(1),
    description: z.string().optional(),
    assigneeRoles: z.array(z.string().min(1)).default([]),
    assigneeUsers: z.array(z.string().min(1)).optional(),
    outputSchema: z.array(schemaFieldSchema).optional(),
  })
  .strict();

export const blueprintLoopBodyNodeSchema = z.discriminatedUnion('kind', [
  blueprintAgentNodeSchema,
  blueprintConditionNodeSchema,
  blueprintParallelNodeSchema,
  blueprintJoinNodeSchema,
  blueprintSupervisorNodeSchema,
  blueprintHumanNodeSchema,
]);

export const blueprintLoopNodeSchema = z
  .object({
    ...blueprintBaseNodeFields,
    kind: z.literal('loop'),
    mode: loopNodeConfigSchema.shape.mode,
    collection: loopNodeConfigSchema.shape.collection,
    condition: loopNodeConfigSchema.shape.condition,
    exitCondition: loopNodeConfigSchema.shape.exitCondition,
    onMaxIterationsExceeded: loopNodeConfigSchema.shape.onMaxIterationsExceeded,
    variables: loopNodeConfigSchema.shape.variables,
    outputMappings: loopNodeConfigSchema.shape.outputMappings,
    maxIterations: loopNodeConfigSchema.shape.maxIterations,
    outputSchema: loopNodeConfigSchema.shape.outputSchema,
    /** 语法糖：直接在 Loop 内声明子步骤，自动展开为带 parentId 的子节点与 body/回边 */
    body: z
      .object({
        nodes: z.array(blueprintLoopBodyNodeSchema).min(1),
        edges: z.array(blueprintEdgeSchema).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const blueprintNodeSchema = z.discriminatedUnion('kind', [
  blueprintAgentNodeSchema,
  blueprintConditionNodeSchema,
  blueprintParallelNodeSchema,
  blueprintJoinNodeSchema,
  blueprintLoopNodeSchema,
  blueprintSupervisorNodeSchema,
  blueprintHumanNodeSchema,
]);
export type BlueprintNode = z.infer<typeof blueprintNodeSchema>;

export const workflowBlueprintSchema = z
  .object({
    name: z.string().trim().min(1, '工作流名称不能为空').max(200),
    start: blueprintStartSchema.optional(),
    nodes: z.array(blueprintNodeSchema),
    edges: z.array(blueprintEdgeSchema).optional(),
    end: blueprintEndSchema.optional(),
    triggers: z.array(blueprintTriggerSchema).max(50).optional(),
  })
  .strict();
export type WorkflowBlueprint = z.infer<typeof workflowBlueprintSchema>;

export const blueprintPatchOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('rename'), name: z.string().trim().min(1).max(200) }).strict(),
  z.object({ op: z.literal('set_start'), start: blueprintStartPatchSchema }).strict(),
  z.object({ op: z.literal('set_end'), end: blueprintEndPatchSchema }).strict(),
  z
    .object({
      op: z.literal('add_node'),
      node: blueprintNodeSchema,
      afterNodeId: entityIdSchema.optional(),
      beforeNodeId: entityIdSchema.optional(),
      connectFrom: z.union([entityIdSchema, blueprintEdgeSchema]).optional(),
      connectTo: z.union([entityIdSchema, blueprintEdgeSchema]).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('update_node'),
      nodeId: entityIdSchema,
      patch: z.record(z.string(), jsonValueSchema),
    })
    .strict(),
  z
    .object({
      op: z.literal('remove_node'),
      nodeId: entityIdSchema,
      reconnectBridge: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('connect'),
      from: entityIdSchema,
      to: entityIdSchema,
      handle: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('disconnect'),
      from: entityIdSchema,
      to: entityIdSchema,
      handle: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('upsert_trigger'),
      trigger: blueprintTriggerSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal('remove_trigger'),
      name: z.string().trim().min(1).max(200),
    })
    .strict(),
]);
export type BlueprintPatchOp = z.infer<typeof blueprintPatchOpSchema>;

const NODE_WIDTH = 240;
const NODE_HEIGHT = 82;
const LOOP_EMPTY_WIDTH = 340;
const LOOP_EMPTY_HEIGHT = 172;
const LOOP_HEADER_HEIGHT = 56;
const LOOP_PADDING_X = 32;
const LOOP_PADDING_BOTTOM = 36;
const RANK_SEP = 90;
const NODE_SEP = 52;
const MARGIN_X = 40;
const MARGIN_Y = 40;

function layoutSubset(
  nodes: Array<{ id: string; width: number; height: number }>,
  edges: Array<{ source: string; target: string }>,
): { positions: Map<string, { x: number; y: number }>; width: number; height: number } {
  if (nodes.length === 0) {
    return { positions: new Map(), width: 0, height: 0 };
  }

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const adj = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  for (const n of nodes) {
    adj.set(n.id, []);
    inDegree.set(n.id, 0);
  }
  for (const e of edges) {
    if (e.source === e.target || !nodeMap.has(e.source) || !nodeMap.has(e.target)) {
      continue;
    }
    adj.get(e.source)!.push(e.target);
    inDegree.set(e.target, (inDegree.get(e.target) ?? 0) + 1);
  }

  // Kahn + 最长路径分层（支持环路容错：若存在环，剩余节点按当前最大层顺延）
  const rank = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodes) {
    if ((inDegree.get(n.id) ?? 0) === 0) {
      queue.push(n.id);
      rank.set(n.id, 0);
    }
  }

  const visited = new Set<string>();
  while (queue.length > 0) {
    const curr = queue.shift()!;
    visited.add(curr);
    const currRank = rank.get(curr) ?? 0;
    for (const next of adj.get(curr) ?? []) {
      rank.set(next, Math.max(rank.get(next) ?? 0, currRank + 1));
      const nextDeg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg <= 0 && !visited.has(next)) {
        queue.push(next);
      }
    }
  }

  let fallbackRank = Math.max(0, ...rank.values());
  for (const n of nodes) {
    if (!rank.has(n.id)) {
      fallbackRank += 1;
      rank.set(n.id, fallbackRank);
    }
  }

  const layers = new Map<number, Array<{ id: string; width: number; height: number }>>();
  for (const n of nodes) {
    const r = rank.get(n.id) ?? 0;
    const list = layers.get(r) ?? [];
    list.push(n);
    layers.set(r, list);
  }

  const sortedRanks = Array.from(layers.keys()).sort((a, b) => a - b);
  const layerX = new Map<number, number>();
  let cursorX = MARGIN_X;
  for (const r of sortedRanks) {
    layerX.set(r, cursorX);
    const maxW = Math.max(...layers.get(r)!.map((n) => n.width));
    cursorX += maxW + RANK_SEP;
  }

  const layerHeights = sortedRanks.map((r) => {
    const items = layers.get(r)!;
    return items.reduce((sum, n) => sum + n.height, 0) + Math.max(0, items.length - 1) * NODE_SEP;
  });
  const totalContentHeight = Math.max(0, ...layerHeights);

  const positions = new Map<string, { x: number; y: number }>();
  for (let i = 0; i < sortedRanks.length; i += 1) {
    const r = sortedRanks[i];
    const items = layers.get(r)!;
    const h = layerHeights[i];
    let cursorY = MARGIN_Y + Math.round((totalContentHeight - h) / 2);
    const x = layerX.get(r)!;
    for (const item of items) {
      positions.set(item.id, { x: Math.round(x), y: Math.round(cursorY) });
      cursorY += item.height + NODE_SEP;
    }
  }

  const totalWidth = Math.max(0, cursorX - RANK_SEP + MARGIN_X);
  const totalHeight = totalContentHeight + MARGIN_Y * 2;
  return { positions, width: totalWidth, height: totalHeight };
}

/**
 * 服务端分层自动排版：
 * 1) 先排布每个 Loop 容器内部节点并计算容器尺寸；
 * 2) 再将顶层节点与 Loop 容器整体水平从左到右分层排布；
 * 3) 最后把 Loop 子节点还原为画布绝对坐标。
 */
export function layoutWorkflowCanvas(
  canvas: EditorCanvasDocument,
): EditorCanvasDocument {
  if (canvas.nodes.length === 0) return canvas;

  const childrenByLoop = new Map<string, CanvasNode[]>();
  const topLevelNodes: CanvasNode[] = [];
  for (const node of canvas.nodes) {
    if (node.parentId) {
      const list = childrenByLoop.get(node.parentId) ?? [];
      list.push(node);
      childrenByLoop.set(node.parentId, list);
    } else {
      topLevelNodes.push(node);
    }
  }

  const loopLayouts = new Map<
    string,
    {
      relativePositions: Map<string, { x: number; y: number }>;
      width: number;
      height: number;
    }
  >();

  for (const node of topLevelNodes) {
    if (node.kind !== 'loop') continue;
    const children = childrenByLoop.get(node.id) ?? [];
    if (children.length === 0) {
      loopLayouts.set(node.id, {
        relativePositions: new Map(),
        width: LOOP_EMPTY_WIDTH,
        height: LOOP_EMPTY_HEIGHT,
      });
      continue;
    }

    const childIds = new Set(children.map((c) => c.id));
    const innerEdges = canvas.edges.filter(
      (e) => childIds.has(e.source) && childIds.has(e.target),
    );
    const subLayout = layoutSubset(
      children.map((c) => ({ id: c.id, width: NODE_WIDTH, height: NODE_HEIGHT })),
      innerEdges,
    );

    const minX = Math.min(...Array.from(subLayout.positions.values()).map((p) => p.x));
    const minY = Math.min(...Array.from(subLayout.positions.values()).map((p) => p.y));
    const maxX = Math.max(
      ...Array.from(subLayout.positions.values()).map((p) => p.x + NODE_WIDTH),
    );
    const maxY = Math.max(
      ...Array.from(subLayout.positions.values()).map((p) => p.y + NODE_HEIGHT),
    );

    const rel = new Map<string, { x: number; y: number }>();
    for (const [childId, pos] of subLayout.positions.entries()) {
      rel.set(childId, {
        x: Math.round(pos.x - minX + LOOP_PADDING_X),
        y: Math.round(pos.y - minY + LOOP_HEADER_HEIGHT + 16),
      });
    }

    const boxWidth = Math.max(
      LOOP_EMPTY_WIDTH,
      maxX - minX + LOOP_PADDING_X * 2,
    );
    const boxHeight = Math.max(
      LOOP_EMPTY_HEIGHT,
      maxY - minY + LOOP_HEADER_HEIGHT + 16 + LOOP_PADDING_BOTTOM,
    );
    loopLayouts.set(node.id, {
      relativePositions: rel,
      width: Math.round(boxWidth),
      height: Math.round(boxHeight),
    });
  }

  const topIds = new Set(topLevelNodes.map((n) => n.id));
  const topEdges = canvas.edges
    .map((e) => {
      const srcNode = canvas.nodes.find((n) => n.id === e.source);
      const tgtNode = canvas.nodes.find((n) => n.id === e.target);
      const source = srcNode?.parentId ?? e.source;
      const target = tgtNode?.parentId ?? e.target;
      return { source, target };
    })
    .filter((e) => e.source !== e.target && topIds.has(e.source) && topIds.has(e.target));

  const topLayout = layoutSubset(
    topLevelNodes.map((n) => {
      const box = loopLayouts.get(n.id);
      return {
        id: n.id,
        width: box?.width ?? NODE_WIDTH,
        height: box?.height ?? NODE_HEIGHT,
      };
    }),
    topEdges,
  );

  const nextNodes = canvas.nodes.map((node) => {
    if (!node.parentId) {
      const pos = topLayout.positions.get(node.id) ?? node.position;
      return { ...node, position: pos };
    }
    const parentPos = topLayout.positions.get(node.parentId) ?? { x: 0, y: 0 };
    const rel = loopLayouts.get(node.parentId)?.relativePositions.get(node.id);
    return {
      ...node,
      position: rel
        ? { x: Math.round(parentPos.x + rel.x), y: Math.round(parentPos.y + rel.y) }
        : node.position,
    };
  });

  return editorCanvasDocumentSchema.parse({
    nodes: nextNodes,
    edges: canvas.edges,
  });
}

function makeEdgeId(
  edge: BlueprintEdge,
  usedIds: Set<string>,
): string {
  const base = edge.handle
    ? `e_${edge.from}_${edge.to}_${edge.handle}`
    : `e_${edge.from}_${edge.to}`;
  let candidate = base.replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!usedIds.has(candidate)) {
    usedIds.add(candidate);
    return candidate;
  }
  let idx = 2;
  while (usedIds.has(`${candidate}_${idx}`)) {
    idx += 1;
  }
  const unique = `${candidate}_${idx}`;
  usedIds.add(unique);
  return unique;
}

function toBusinessNodeConfig(node: BlueprintNode): BusinessNodeConfig {
  switch (node.kind) {
    case 'agent': {
      const { id: _id, label: _label, parentId: _parentId, ...rest } = node;
      return rest;
    }
    case 'condition': {
      const { id: _id, label: _label, parentId: _parentId, ...rest } = node;
      return rest;
    }
    case 'parallel':
      return { kind: 'parallel' };
    case 'join': {
      const { id: _id, label: _label, parentId: _parentId, ...rest } = node;
      return rest;
    }
    case 'loop': {
      const {
        id: _id,
        label: _label,
        parentId: _parentId,
        body: _body,
        ...rest
      } = node;
      return rest;
    }
    case 'supervisor': {
      const { id: _id, label: _label, parentId: _parentId, ...rest } = node;
      return rest;
    }
    case 'human': {
      const { id: _id, label: _label, parentId: _parentId, ...rest } = node;
      return rest;
    }
  }
}

/**
 * 保留已有画布节点坐标，仅对新增节点基于上下游或父容器就近分配不重叠位置。
 */
function preserveAndPlaceNodes(
  rawCanvas: EditorCanvasDocument,
  existingCanvas: EditorCanvasDocument,
): EditorCanvasDocument {
  const existingPosById = new Map(
    existingCanvas.nodes.map((n) => [n.id, n.position]),
  );
  const existingEdgeIdMap = new Map(
    existingCanvas.edges.map((e) => [
      `${e.source}->${e.target}:${e.sourceHandle ?? ''}`,
      e.id,
    ]),
  );

  const usedEdgeIds = new Set<string>();
  const edges: CanvasEdge[] = rawCanvas.edges.map((e) => {
    const key = `${e.source}->${e.target}:${e.sourceHandle ?? ''}`;
    const prevId = existingEdgeIdMap.get(key);
    if (prevId && !usedEdgeIds.has(prevId)) {
      usedEdgeIds.add(prevId);
      return { ...e, id: prevId };
    }
    let candidate = e.id;
    let idx = 2;
    while (usedEdgeIds.has(candidate)) {
      candidate = `${e.id}_${idx}`;
      idx += 1;
    }
    usedEdgeIds.add(candidate);
    return { ...e, id: candidate };
  });

  const placedPositions = new Map<string, { x: number; y: number }>();
  for (const node of rawCanvas.nodes) {
    const prev = existingPosById.get(node.id);
    if (prev) {
      placedPositions.set(node.id, { x: prev.x, y: prev.y });
    }
  }

  const collides = (pos: { x: number; y: number }, ignoreId: string): boolean => {
    for (const [id, other] of placedPositions.entries()) {
      if (id === ignoreId) continue;
      if (
        Math.abs(pos.x - other.x) < NODE_WIDTH + 20 &&
        Math.abs(pos.y - other.y) < NODE_HEIGHT + 20
      ) {
        return true;
      }
    }
    return false;
  };

  for (const node of rawCanvas.nodes) {
    if (placedPositions.has(node.id)) continue;

    let candidate = { x: MARGIN_X, y: MARGIN_Y };
    const incoming = edges.find(
      (e) => e.target === node.id && placedPositions.has(e.source),
    );
    const outgoing = edges.find(
      (e) => e.source === node.id && placedPositions.has(e.target),
    );

    if (incoming) {
      const srcPos = placedPositions.get(incoming.source)!;
      candidate = { x: srcPos.x + NODE_WIDTH + RANK_SEP, y: srcPos.y };
    } else if (outgoing) {
      const tgtPos = placedPositions.get(outgoing.target)!;
      candidate = { x: Math.max(MARGIN_X, tgtPos.x - NODE_WIDTH - RANK_SEP), y: tgtPos.y };
    } else if (node.parentId && placedPositions.has(node.parentId)) {
      const pPos = placedPositions.get(node.parentId)!;
      candidate = { x: pPos.x + LOOP_PADDING_X, y: pPos.y + LOOP_HEADER_HEIGHT + 16 };
    } else if (placedPositions.size > 0) {
      const maxX = Math.max(...Array.from(placedPositions.values()).map((p) => p.x));
      candidate = { x: maxX + NODE_WIDTH + RANK_SEP, y: MARGIN_Y };
    }

    let attempts = 0;
    while (collides(candidate, node.id) && attempts < 20) {
      candidate = { x: candidate.x, y: candidate.y + NODE_HEIGHT + NODE_SEP };
      attempts += 1;
    }
    placedPositions.set(node.id, candidate);
  }

  return editorCanvasDocumentSchema.parse({
    nodes: rawCanvas.nodes.map((n) => ({
      ...n,
      position: placedPositions.get(n.id) ?? n.position,
    })),
    edges,
  });
}

/**
 * 将声明式 `WorkflowBlueprint` 转换为标准 `{ name, canvas, business, triggers }` 并自动排版（或保留原布局）。
 */
export function blueprintToCanvasAndBusiness(
  input: WorkflowBlueprint,
  options?: {
    existingCanvas?: EditorCanvasDocument;
    preserveLayout?: boolean;
  },
): {
  name: string;
  canvas: EditorCanvasDocument;
  business: WorkbenchBusinessConfig;
  triggers: BlueprintTrigger[];
} {
  const blueprint = workflowBlueprintSchema.parse(input);
  const startId = blueprint.start?.id ?? 'start';
  const endId = blueprint.end?.id ?? 'end';

  const canvasNodes: CanvasNode[] = [
    {
      id: startId,
      kind: 'start',
      label: blueprint.start?.label ?? '开始',
      position: { x: 0, y: 0 },
    },
  ];
  const businessNodes: Record<string, BusinessNodeConfig> = {
    [startId]: {
      kind: 'start',
      inputSchema: blueprint.start?.inputSchema ?? [],
      ...(blueprint.start?.businessIdentifierField
        ? { businessIdentifierField: blueprint.start.businessIdentifierField }
        : {}),
    },
  };

  const expandedEdges: BlueprintEdge[] = [...(blueprint.edges ?? [])];
  const topLevelOrder: string[] = [];

  for (const node of blueprint.nodes) {
    if (!node.parentId) {
      topLevelOrder.push(node.id);
    }
    canvasNodes.push({
      id: node.id,
      kind: node.kind,
      label: node.label,
      position: { x: 0, y: 0 },
      ...(node.parentId ? { parentId: node.parentId } : {}),
    });
    businessNodes[node.id] = toBusinessNodeConfig(node);

    if (node.kind === 'loop' && node.body && node.body.nodes.length > 0) {
      const bodyNodes = node.body.nodes;
      for (const child of bodyNodes) {
        canvasNodes.push({
          id: child.id,
          kind: child.kind,
          label: child.label,
          position: { x: 0, y: 0 },
          parentId: node.id,
        });
        businessNodes[child.id] = toBusinessNodeConfig(child);
      }

      if (node.body.edges && node.body.edges.length > 0) {
        const hasBodyEntry = node.body.edges.some(
          (e) => e.from === node.id && e.handle === 'body',
        );
        if (!hasBodyEntry) {
          expandedEdges.push({
            from: node.id,
            to: bodyNodes[0].id,
            handle: 'body',
          });
        }
        expandedEdges.push(...node.body.edges);
      } else {
        expandedEdges.push({
          from: node.id,
          to: bodyNodes[0].id,
          handle: 'body',
        });
        for (let i = 0; i < bodyNodes.length - 1; i += 1) {
          expandedEdges.push({
            from: bodyNodes[i].id,
            to: bodyNodes[i + 1].id,
          });
        }
        expandedEdges.push({
          from: bodyNodes[bodyNodes.length - 1].id,
          to: node.id,
        });
      }
    }
  }

  canvasNodes.push({
    id: endId,
    kind: 'end',
    label: blueprint.end?.label ?? '结束',
    position: { x: 0, y: 0 },
  });
  businessNodes[endId] = {
    kind: 'end',
    outputs: blueprint.end?.outputs ?? [],
  };

  if (!blueprint.edges || blueprint.edges.length === 0) {
    if (topLevelOrder.length === 0) {
      expandedEdges.push({ from: startId, to: endId });
    } else {
      expandedEdges.push({ from: startId, to: topLevelOrder[0] });
      for (let i = 0; i < topLevelOrder.length - 1; i += 1) {
        const currId = topLevelOrder[i];
        const currConfig = businessNodes[currId];
        expandedEdges.push({
          from: currId,
          to: topLevelOrder[i + 1],
          ...(currConfig?.kind === 'loop' ? { handle: 'next' } : {}),
        });
      }
      const lastId = topLevelOrder[topLevelOrder.length - 1];
      const lastConfig = businessNodes[lastId];
      expandedEdges.push({
        from: lastId,
        to: endId,
        ...(lastConfig?.kind === 'loop' ? { handle: 'next' } : {}),
      });
    }
  }

  const usedEdgeIds = new Set<string>();
  const canvasEdges: CanvasEdge[] = expandedEdges.map((edge) => ({
    id: makeEdgeId(edge, usedEdgeIds),
    source: edge.from,
    target: edge.to,
    ...(edge.handle ? { sourceHandle: edge.handle } : {}),
  }));

  const rawCanvas = editorCanvasDocumentSchema.parse({
    nodes: canvasNodes,
    edges: canvasEdges,
  });
  const layoutedCanvas =
    options?.preserveLayout && options?.existingCanvas
      ? preserveAndPlaceNodes(rawCanvas, options.existingCanvas)
      : layoutWorkflowCanvas(rawCanvas);
  const business = businessConfigSchema.parse({ nodes: businessNodes });

  return {
    name: blueprint.name,
    canvas: layoutedCanvas,
    business,
    triggers: blueprint.triggers ?? [],
  };
}

/**
 * 将已有的 `{ canvas, business }` 反转为无坐标、可读的 `WorkflowBlueprint`。
 */
export function canvasAndBusinessToBlueprint(params: {
  name: string;
  canvas: EditorCanvasDocument;
  business: WorkbenchBusinessConfig;
  triggers?: BlueprintTrigger[];
}): WorkflowBlueprint {
  const startNode = params.canvas.nodes.find((n) => n.kind === 'start');
  const endNode = params.canvas.nodes.find((n) => n.kind === 'end');
  const startConfig = startNode ? params.business.nodes[startNode.id] : undefined;
  const endConfig = endNode ? params.business.nodes[endNode.id] : undefined;

  const nodes: BlueprintNode[] = [];
  for (const node of params.canvas.nodes) {
    if (node.kind === 'start' || node.kind === 'end') continue;
    const cfg = params.business.nodes[node.id];
    if (!cfg || cfg.kind === 'start' || cfg.kind === 'end') continue;
    nodes.push({
      id: node.id,
      label: node.label,
      ...(node.parentId ? { parentId: node.parentId } : {}),
      ...cfg,
    } as BlueprintNode);
  }

  const edges: BlueprintEdge[] = params.canvas.edges.map((e) => ({
    from: e.source,
    to: e.target,
    ...(e.sourceHandle ? { handle: e.sourceHandle } : {}),
  }));

  return {
    name: params.name,
    start: {
      id: startNode?.id ?? 'start',
      label: startNode?.label ?? '开始',
      inputSchema: startConfig?.kind === 'start' ? startConfig.inputSchema : [],
      ...(startConfig?.kind === 'start' && startConfig.businessIdentifierField
        ? { businessIdentifierField: startConfig.businessIdentifierField }
        : {}),
    },
    nodes,
    edges,
    end: {
      id: endNode?.id ?? 'end',
      label: endNode?.label ?? '结束',
      outputs: endConfig?.kind === 'end' ? endConfig.outputs : [],
    },
    ...(params.triggers ? { triggers: params.triggers } : {}),
  };
}

function edgeEquals(a: BlueprintEdge, b: BlueprintEdge): boolean {
  return a.from === b.from && a.to === b.to && (a.handle ?? undefined) === (b.handle ?? undefined);
}

/**
 * 对 `WorkflowBlueprint` 应用增量语义补丁（增删改节点、缝合连线、更新起止节点与触发器）。
 */
export function applyBlueprintPatch(
  input: WorkflowBlueprint,
  ops: BlueprintPatchOp[],
): WorkflowBlueprint {
  const bp: WorkflowBlueprint = structuredClone(input);
  const edges: BlueprintEdge[] = bp.edges ? [...bp.edges] : [];
  const triggers: BlueprintTrigger[] = bp.triggers ? [...bp.triggers] : [];

  for (const op of ops) {
    switch (op.op) {
      case 'rename':
        bp.name = op.name;
        break;
      case 'set_start':
        bp.start = {
          ...(bp.start ?? {}),
          ...(op.start.label !== undefined ? { label: op.start.label } : {}),
          inputSchema: op.start.inputSchema ?? bp.start?.inputSchema ?? [],
          ...(op.start.businessIdentifierField !== undefined
            ? { businessIdentifierField: op.start.businessIdentifierField }
            : {}),
          id: op.start.id ?? bp.start?.id ?? 'start',
        };
        break;
      case 'set_end':
        bp.end = {
          ...(bp.end ?? {}),
          ...(op.end.label !== undefined ? { label: op.end.label } : {}),
          outputs: op.end.outputs ?? bp.end?.outputs ?? [],
          id: op.end.id ?? bp.end?.id ?? 'end',
        };
        break;
      case 'add_node': {
        if (bp.nodes.some((n) => n.id === op.node.id)) {
          throw new Error(`节点 ${op.node.id} 已存在，无法重复添加`);
        }
        bp.nodes.push(op.node);

        if (op.afterNodeId) {
          const outgoing = edges.filter((e) => e.from === op.afterNodeId);
          if (outgoing.length === 1 && !outgoing[0].handle) {
            const oldTarget = outgoing[0].to;
            const idx = edges.findIndex((e) => edgeEquals(e, outgoing[0]));
            if (idx !== -1) edges.splice(idx, 1);
            edges.push({ from: op.afterNodeId, to: op.node.id });
            edges.push({ from: op.node.id, to: oldTarget });
          } else {
            edges.push({ from: op.afterNodeId, to: op.node.id });
          }
        } else if (op.beforeNodeId) {
          const incoming = edges.filter((e) => e.to === op.beforeNodeId);
          if (incoming.length === 1) {
            const oldSource = incoming[0].from;
            const oldHandle = incoming[0].handle;
            const idx = edges.findIndex((e) => edgeEquals(e, incoming[0]));
            if (idx !== -1) edges.splice(idx, 1);
            edges.push({
              from: oldSource,
              to: op.node.id,
              ...(oldHandle ? { handle: oldHandle } : {}),
            });
            edges.push({ from: op.node.id, to: op.beforeNodeId });
          } else {
            edges.push({ from: op.node.id, to: op.beforeNodeId });
          }
        } else {
          if (op.connectFrom) {
            const edge: BlueprintEdge =
              typeof op.connectFrom === 'string'
                ? { from: op.connectFrom, to: op.node.id }
                : op.connectFrom;
            edges.push(edge);
          }
          if (op.connectTo) {
            const edge: BlueprintEdge =
              typeof op.connectTo === 'string'
                ? { from: op.node.id, to: op.connectTo }
                : op.connectTo;
            edges.push(edge);
          }
        }
        break;
      }
      case 'update_node': {
        const idx = bp.nodes.findIndex((n) => n.id === op.nodeId);
        if (idx === -1) {
          throw new Error(`未找到节点 ${op.nodeId}`);
        }
        const merged = {
          ...bp.nodes[idx],
          ...(op.patch as Record<string, JsonValue>),
          id: bp.nodes[idx].id,
          kind: bp.nodes[idx].kind,
        };
        bp.nodes[idx] = blueprintNodeSchema.parse(merged);
        break;
      }
      case 'remove_node': {
        const target = bp.nodes.find((n) => n.id === op.nodeId);
        if (!target) {
          throw new Error(`未找到节点 ${op.nodeId}`);
        }
        const childIds = new Set(
          bp.nodes.filter((n) => n.parentId === op.nodeId).map((n) => n.id),
        );
        const removedIds = new Set([op.nodeId, ...childIds]);

        if (op.reconnectBridge) {
          const incoming = edges.filter((e) => e.to === op.nodeId);
          const outgoing = edges.filter(
            (e) => e.from === op.nodeId && !childIds.has(e.to),
          );
          for (const inc of incoming) {
            for (const out of outgoing) {
              const bridged: BlueprintEdge = {
                from: inc.from,
                to: out.to,
                ...(inc.handle ? { handle: inc.handle } : {}),
              };
              if (!edges.some((e) => edgeEquals(e, bridged))) {
                edges.push(bridged);
              }
            }
          }
        }

        bp.nodes = bp.nodes.filter((n) => !removedIds.has(n.id));
        for (let i = edges.length - 1; i >= 0; i -= 1) {
          if (removedIds.has(edges[i].from) || removedIds.has(edges[i].to)) {
            edges.splice(i, 1);
          }
        }
        break;
      }
      case 'connect': {
        const edge: BlueprintEdge = {
          from: op.from,
          to: op.to,
          ...(op.handle ? { handle: op.handle } : {}),
        };
        if (!edges.some((e) => edgeEquals(e, edge))) {
          edges.push(edge);
        }
        break;
      }
      case 'disconnect': {
        for (let i = edges.length - 1; i >= 0; i -= 1) {
          const e = edges[i];
          if (
            e.from === op.from &&
            e.to === op.to &&
            (op.handle === undefined || e.handle === op.handle)
          ) {
            edges.splice(i, 1);
          }
        }
        break;
      }
      case 'upsert_trigger': {
        const idx = triggers.findIndex((t) => t.name === op.trigger.name);
        if (idx >= 0) {
          triggers[idx] = op.trigger;
        } else {
          triggers.push(op.trigger);
        }
        break;
      }
      case 'remove_trigger': {
        for (let i = triggers.length - 1; i >= 0; i -= 1) {
          if (triggers[i].name === op.name) {
            triggers.splice(i, 1);
          }
        }
        break;
      }
    }
  }

  bp.edges = edges;
  bp.triggers = triggers;
  return bp;
}
