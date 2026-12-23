// 工作流编辑器探索模块的类型定义（Spike 阶段最小模型，非最终产品 DSL）

export type SchemaFieldType = 'string' | 'number' | 'boolean' | 'array' | 'object';
export type SchemaFieldItemType = 'string' | 'number' | 'boolean' | 'object';

export interface SchemaField {
  id?: string;
  name: string;
  type: SchemaFieldType;
  itemType?: SchemaFieldItemType;
  fields?: SchemaField[];
  description?: string;
}

export type WorkflowNodeType =
  | 'start'
  | 'agent'
  | 'condition'
  | 'parallel'
  | 'join'
  | 'loop'
  | 'supervisor'
  | 'human'
  | 'end';

export interface EditorNodeData {
  label: string;
  type: WorkflowNodeType;
  outputSchema?: SchemaField[];
}

export interface EditorNode {
  id: string;
  data: EditorNodeData;
}

export interface EditorEdge {
  id?: string;
  source: string;
  target: string;
}
