import type {
  SchemaField as ContractSchemaField,
  WorkflowNodeKind,
} from '@workbench-workflow/contracts'

/** 编辑器组件复用契约层的字段定义，保证前后端同一份输出约定 */
export type SchemaField = ContractSchemaField

/** 组件展示视图（由画布与业务配置派生，不作为额外状态源） */
export interface EditorNode {
  id: string
  data: {
    label: string
    type: WorkflowNodeKind
    outputSchema?: SchemaField[]
  }
}

export interface EditorEdge {
  id?: string
  source: string
  target: string
  sourceHandle?: string
}
