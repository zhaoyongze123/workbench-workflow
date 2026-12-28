import { z } from 'zod';
import { entityIdSchema } from './schema.js';

// ---------------------------------------------------------------------------
// 编辑器画布数据：只描述节点身份、类型、展示与连接关系，不保存业务配置或执行定义
// ---------------------------------------------------------------------------

export const workflowNodeKindSchema = z.enum([
  'start',
  'agent',
  'condition',
  'parallel',
  'join',
  'loop',
  'supervisor',
  'human',
  'end',
]);
export type WorkflowNodeKind = z.infer<typeof workflowNodeKindSchema>;

export const canvasPositionSchema = z
  .object({
    x: z.number(),
    y: z.number(),
  })
  .strict();
export type CanvasPosition = z.infer<typeof canvasPositionSchema>;

export const canvasNodeSchema = z
  .object({
    id: entityIdSchema,
    kind: workflowNodeKindSchema,
    label: z.string().min(1).max(120),
    position: canvasPositionSchema,
    /** 循环体等子画布节点指向所属容器节点 id；执行结构仍由业务节点类型决定 */
    parentId: entityIdSchema.optional(),
  })
  .strict();
export type CanvasNode = z.infer<typeof canvasNodeSchema>;

export const canvasEdgeSchema = z
  .object({
    id: entityIdSchema,
    source: entityIdSchema,
    target: entityIdSchema,
    /** 条件分支或并行分支的出口标识（分支 id），与业务配置中的分支 id 对应 */
    sourceHandle: z.string().min(1).optional(),
  })
  .strict();
export type CanvasEdge = z.infer<typeof canvasEdgeSchema>;

export const editorCanvasDocumentSchema = z
  .object({
    nodes: z.array(canvasNodeSchema).min(1),
    edges: z.array(canvasEdgeSchema),
  })
  .strict();
export type EditorCanvasDocument = z.infer<typeof editorCanvasDocumentSchema>;

/** 试跑保留所有可能到达目标的路径。实际执行哪些分支仍由引擎根据输入决定。 */
export function getNodeTestScope(canvas: EditorCanvasDocument, targetId: string) {
  const target = canvas.nodes.find((node) => node.id === targetId);
  if (!target) return { code: 'TEST_NODE_NOT_FOUND', message: '测试节点不存在，请重新选择节点' } as const;
  if (target.kind === 'start') {
    return { code: 'START_NODE_NOT_TESTABLE', message: '请测试后续节点或整个草稿' } as const;
  }
  const fullTest = {
    code: 'CONTROL_NODE_NEEDS_FULL_TEST',
    message: '此节点依赖完整的分支或循环结构，请测试整个草稿',
  } as const;
  if (target.parentId || ['parallel', 'join', 'loop'].includes(target.kind)) return fullTest;
  const parents = new Map<string, string[]>();
  for (const edge of canvas.edges) {
    const list = parents.get(edge.target) ?? [];
    list.push(edge.source);
    parents.set(edge.target, list);
  }
  const included = new Set([targetId]);
  for (const id of included) {
    for (const source of parents.get(id) ?? []) included.add(source);
  }
  const nodes = canvas.nodes.filter((node) => included.has(node.id));
  if (!nodes.some((node) => node.kind === 'start')) {
    return { code: 'TEST_NODE_NOT_CONNECTED', message: '请先将此节点连接到开始节点' } as const;
  }
  // 分支内截断会丢失兄弟路径，无法编译完整的条件或并行结构。
  const forks = new Set(nodes.filter((node) =>
    node.id !== targetId && (node.kind === 'condition' || node.kind === 'parallel'),
  ).map((node) => node.id));
  if (canvas.edges.some((edge) => forks.has(edge.source) && !included.has(edge.target))) {
    return fullTest;
  }
  return { target, included, nodes } as const;
}
