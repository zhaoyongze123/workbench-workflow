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
