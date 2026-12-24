import type { WorkflowNodeKind } from '@workbench-workflow/contracts'

export type SelectOption = {
  value: string
  label: string
}

/**
 * 配置表单字段声明：面向业务用户使用清晰中文标签，隐藏底层引擎术语；
 * Agent 选择器独立渲染在 AgentConfigForm 顶部，因此 agent 字段列表不含重复的 agentCode 文本框。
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

export function isFieldGroup(
  field: NodeConfigField
): field is NodeConfigFieldGroup {
  return field.type === 'group'
}

const OUTPUT_SCHEMA_FIELD: NodeConfigFieldBase = {
  key: 'outputSchema',
  label: '输出字段定义',
  type: 'schema-builder',
}

export function getNodeConfigFields(kind: WorkflowNodeKind): NodeConfigField[] {
  switch (kind) {
    case 'agent':
      return [
        {
          key: 'instruction',
          label: '任务指令',
          type: 'template-textarea',
          required: true,
          rows: 4,
          placeholder: '描述该步骤需要完成的任务，输入 @ 可引用上游字段',
        },
        {
          label: '重试与超时',
          type: 'group',
          defaultExpanded: false,
          fields: [
            {
              key: 'retryCount',
              label: '失败重试次数',
              type: 'number',
              min: 0,
              placeholder: '留空使用平台默认策略',
            },
            {
              key: 'timeoutSeconds',
              label: '单次超时（秒）',
              type: 'number',
              min: 1,
              placeholder: '留空使用平台默认策略',
            },
          ],
        },
        {
          label: '输出字段约定',
          type: 'group',
          defaultExpanded: true,
          fields: [OUTPUT_SCHEMA_FIELD],
        },
      ]
    case 'join':
      return [
        {
          key: 'waitFor',
          label: '汇聚规则',
          type: 'select',
          options: [
            { value: 'all', label: '等待全部分支完成' },
            { value: 'any', label: '任一分支完成即继续' },
          ],
          defaultValue: 'all',
        },
        {
          label: '输出字段约定',
          type: 'group',
          defaultExpanded: true,
          fields: [OUTPUT_SCHEMA_FIELD],
        },
      ]
    case 'loop':
      return [
        {
          key: 'mode',
          label: '循环方式',
          type: 'select',
          options: [
            { value: 'condition', label: '满足条件时继续' },
            { value: 'collection', label: '逐项遍历列表' },
          ],
          defaultValue: 'condition',
        },
        {
          key: 'collection',
          label: '待遍历列表',
          type: 'template-input',
          placeholder: '输入 @ 引用上游列表字段',
          showWhen: { field: 'mode', equals: 'collection' },
        },
        {
          key: 'condition',
          label: '继续循环条件',
          type: 'text',
          placeholder: '填写继续循环的判断条件表达式',
          showWhen: { field: 'mode', equals: 'condition' },
        },
        {
          key: 'maxIterations',
          label: '最大循环次数',
          type: 'number',
          min: 1,
          defaultValue: '3',
        },
        {
          label: '输出字段约定',
          type: 'group',
          defaultExpanded: true,
          fields: [OUTPUT_SCHEMA_FIELD],
        },
      ]
    case 'supervisor':
      return [
        {
          key: 'goal',
          label: '协作目标',
          type: 'text',
          required: true,
          placeholder: '描述本次多智能体协作要达成的最终目标',
        },
        {
          key: 'allowedAgents',
          label: '可调用的 Agent 列表',
          type: 'text',
          required: true,
          placeholder: '多个 Agent 标识用英文逗号分隔，例如 research-agent, writer-agent',
        },
        {
          key: 'maxSteps',
          label: '最大协作轮数',
          type: 'number',
          min: 1,
          defaultValue: '3',
        },
        {
          label: '输出字段约定',
          type: 'group',
          defaultExpanded: false,
          fields: [OUTPUT_SCHEMA_FIELD],
        },
      ]
    case 'human':
      return [
        {
          key: 'title',
          label: '任务标题',
          type: 'text',
          required: true,
          placeholder: '例如：审核日报内容并确认发布',
        },
        {
          key: 'description',
          label: '处理指引',
          type: 'template-textarea',
          rows: 3,
          placeholder: '说明处理人需要核对的内容，输入 @ 可插入上游结果',
        },
        {
          key: 'assigneeRoles',
          label: '负责角色',
          type: 'text',
          required: true,
          placeholder: '多个角色用英文逗号分隔，例如 reviewer, ops',
        },
        {
          label: '需填写的反馈字段',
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
