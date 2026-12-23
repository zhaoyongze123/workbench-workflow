import type { WorkflowNodeKind } from '@workbench-workflow/contracts'

export type SelectOption = {
  value: string
  label: string
}

/**
 * 配置表单字段声明（结构迁移自 vercel-labs/workflow-builder-template plugins/registry.ts），
 * 字段类型收敛为本项目实际使用的 shadcn 表单控件；模板字段复用已验证的 TemplateBadgeInput，
 * 多行模板字段使用迁移后的 TemplateBadgeTextarea。
 */
export type NodeConfigFieldBase = {
  key: string
  label: string
  type:
    | 'template-input'
    | 'template-textarea'
    | 'text'
    | 'number'
    | 'select'
    | 'schema-builder'
  placeholder?: string
  defaultValue?: string
  options?: SelectOption[]
  min?: number
  rows?: number
  required?: boolean
  showWhen?: {
    field: string
    equals: string | number | boolean
  }
}

export type NodeConfigFieldGroup = {
  label: string
  type: 'group'
  fields: NodeConfigFieldBase[]
  defaultExpanded?: boolean
}

export type NodeConfigField = NodeConfigFieldBase | NodeConfigFieldGroup

export function isFieldGroup(field: NodeConfigField): field is NodeConfigFieldGroup {
  return field.type === 'group'
}

const OUTPUT_SCHEMA_FIELD: NodeConfigFieldBase = {
  key: 'outputSchema',
  label: '输出约定',
  type: 'schema-builder',
}

export function getNodeConfigFields(kind: WorkflowNodeKind): NodeConfigField[] {
  switch (kind) {
    case 'agent':
      return [
        {
          key: 'agentCode',
          label: 'Agent 引用（agentCode）',
          type: 'text',
          required: true,
          placeholder: '例如 calc-agent',
        },
        {
          key: 'instruction',
          label: '任务指令',
          type: 'template-textarea',
          required: true,
          rows: 4,
          placeholder: '输入 @ 引用可见变量，支持多行',
        },
        {
          label: '执行策略',
          type: 'group',
          defaultExpanded: false,
          fields: [
            {
              key: 'retryCount',
              label: '重试次数',
              type: 'number',
              min: 0,
              placeholder: '使用 Conductor 默认值',
            },
            {
              key: 'timeoutSeconds',
              label: '超时时间（秒）',
              type: 'number',
              min: 1,
              placeholder: '使用 Conductor 默认值',
            },
          ],
        },
        {
          label: '输出约定',
          type: 'group',
          defaultExpanded: true,
          fields: [OUTPUT_SCHEMA_FIELD],
        },
      ]
    case 'join':
      return [
        {
          key: 'waitFor',
          label: '汇聚等待规则',
          type: 'select',
          options: [
            { value: 'all', label: '等待全部分支（all）' },
            { value: 'any', label: '任一分支满足即继续（any）' },
          ],
          defaultValue: 'all',
        },
        {
          label: '输出约定',
          type: 'group',
          defaultExpanded: true,
          fields: [OUTPUT_SCHEMA_FIELD],
        },
      ]
    case 'loop':
      return [
        {
          key: 'mode',
          label: '循环模式',
          type: 'select',
          options: [
            { value: 'condition', label: '条件循环（condition）' },
            { value: 'collection', label: '集合遍历（collection）' },
          ],
          defaultValue: 'condition',
        },
        {
          key: 'collection',
          label: '集合输入',
          type: 'template-input',
          placeholder: '例如 @ 引用数组变量',
          showWhen: { field: 'mode', equals: 'collection' },
        },
        {
          key: 'condition',
          label: '循环继续条件',
          type: 'text',
          placeholder: 'Conductor loopCondition 表达式',
          showWhen: { field: 'mode', equals: 'condition' },
        },
        {
          key: 'maxIterations',
          label: '最大迭代次数',
          type: 'number',
          min: 1,
          defaultValue: '3',
        },
        {
          label: '输出约定',
          type: 'group',
          defaultExpanded: true,
          fields: [OUTPUT_SCHEMA_FIELD],
        },
      ]
    case 'supervisor':
      return [
        {
          key: 'goal',
          label: '编排目标',
          type: 'text',
          required: true,
          placeholder: '描述 Supervisor 要达成的业务目标',
        },
        {
          key: 'allowedAgents',
          label: '允许调用的 Agent',
          type: 'text',
          required: true,
          placeholder: '多个 agentCode 用英文逗号分隔',
        },
        {
          key: 'maxSteps',
          label: '最大步数',
          type: 'number',
          min: 1,
          defaultValue: '3',
        },
        {
          label: '输出约定',
          type: 'group',
          defaultExpanded: false,
          fields: [OUTPUT_SCHEMA_FIELD],
        },
      ]
    case 'human':
      return [
        {
          key: 'title',
          label: '人工任务标题',
          type: 'text',
          required: true,
          placeholder: '例如 人工确认',
        },
        {
          key: 'description',
          label: '任务说明',
          type: 'template-textarea',
          rows: 3,
          placeholder: '可引用上游变量 @',
        },
        {
          key: 'assigneeRoles',
          label: '处理角色',
          type: 'text',
          required: true,
          placeholder: '多个角色用英文逗号分隔',
        },
        {
          label: '输出约定',
          type: 'group',
          defaultExpanded: false,
          fields: [OUTPUT_SCHEMA_FIELD],
        },
      ]
    case 'start':
    case 'end':
    case 'condition':
    case 'parallel':
      return []
  }
}
