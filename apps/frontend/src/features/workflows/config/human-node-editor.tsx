import { AlertTriangle, Plus, X } from 'lucide-react'
import { useState } from 'react'
import type {
  BusinessNodeConfig,
  SchemaField,
} from '@workbench-workflow/contracts'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { SchemaBuilder } from '../components/schema-builder'
import { TemplateBadgeTextarea } from '../components/template-badge-textarea'
import { useWorkflowEditorStore } from '../store/workflow-editor-store'

type HumanConfig = Extract<BusinessNodeConfig, { kind: 'human' }>

const APPROVAL_FORM_PRESET: SchemaField[] = [
  {
    name: 'approved',
    type: 'boolean',
    required: true,
    description: '是否批准通过',
  },
  {
    name: 'comment',
    type: 'string',
    required: false,
    description: '审批意见或补充说明',
  },
]

/**
 * 人工确认节点配置：
 * - 待办标题 + 审批/处理说明（支持 @ 变量引用）
 * - 授权处理角色（诚实过渡方案：结构化标签录入，绝不编造虚假角色预设，显式标明未校验状态）
 * - 人工需反馈的字段（直接位于主配置区，提供一键填入“审批结论 + 审批意见”）
 */
export function HumanNodeEditor({
  nodeId,
  config,
}: {
  nodeId: string
  config: HumanConfig
}) {
  const { updateNodeConfig, updateNodeOutputSchema } = useWorkflowEditorStore()
  const [roleDraft, setRoleDraft] = useState('')

  const roles = config.assigneeRoles.filter((r) => r.trim().length > 0)

  const addRole = () => {
    const trimmed = roleDraft.trim()
    if (!trimmed) return
    if (roles.includes(trimmed)) {
      setRoleDraft('')
      return
    }
    updateNodeConfig(nodeId, {
      ...config,
      assigneeRoles: [...roles, trimmed],
    })
    setRoleDraft('')
  }

  const removeRole = (target: string) => {
    updateNodeConfig(nodeId, {
      ...config,
      assigneeRoles: roles.filter((item) => item !== target),
    })
  }

  return (
    <FieldGroup className='gap-4' data-testid='human-node-editor'>
      <Field className='gap-1.5'>
        <FieldLabel className='text-xs' htmlFor='human-title'>
          待办标题
          <span className='text-destructive'>*</span>
        </FieldLabel>
        <Input
          className='h-8 text-xs'
          id='human-title'
          onChange={(event) =>
            updateNodeConfig(nodeId, { ...config, title: event.target.value })
          }
          placeholder='例如：审核风险评估报告'
          value={config.title}
        />
      </Field>

      <Field className='gap-1.5'>
        <FieldLabel className='text-xs' htmlFor='human-description'>
          处理说明
        </FieldLabel>
        <TemplateBadgeTextarea
          id='human-description'
          onChange={(description) =>
            updateNodeConfig(nodeId, { ...config, description })
          }
          placeholder='展示给审批人的背景信息，输入 @ 可插入上游分析结果'
          rows={3}
          value={config.description ?? ''}
        />
      </Field>

      <Field className='gap-1.5'>
        <div className='flex items-center justify-between gap-2'>
          <FieldLabel className='text-xs' htmlFor='human-role-input'>
            授权处理角色
            <span className='text-destructive'>*</span>
          </FieldLabel>
          <span
            className='inline-flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400'
            data-testid='human-roles-unverified-badge'
          >
            <AlertTriangle className='size-3' />
            未校验权限
          </span>
        </div>

        <div className='flex items-center gap-1.5'>
          <Input
            className='h-8 min-w-0 flex-1 text-xs'
            id='human-role-input'
            onChange={(event) => setRoleDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                addRole()
              }
            }}
            placeholder='输入平台角色标识，按回车添加'
            value={roleDraft}
          />
          <Button
            className='h-8 px-2.5 text-xs'
            disabled={roleDraft.trim().length === 0}
            onClick={addRole}
            size='sm'
            type='button'
            variant='outline'
          >
            <Plus className='size-3.5' />
            添加
          </Button>
        </div>

        {roles.length > 0 && (
          <div className='flex flex-wrap gap-1.5 pt-1'>
            {roles.map((role) => (
              <Badge className='gap-1 pr-1 font-normal' key={role} variant='secondary'>
                <span className='max-w-40 truncate'>{role}</span>
                <button
                  aria-label={`移除角色 ${role}`}
                  className='rounded-sm p-0.5 text-muted-foreground hover:bg-background/60 hover:text-foreground'
                  onClick={() => removeRole(role)}
                  type='button'
                >
                  <X className='size-3' />
                </button>
              </Badge>
            ))}
          </div>
        )}

        <p className='text-[11px] leading-relaxed text-muted-foreground'>
          Workbench 角色目录接口暂未开放，当前无法自动核验角色是否存在，请填写平台真实角色标识。
        </p>
      </Field>

      <div className='flex flex-col gap-1.5'>
        <div className='flex items-center justify-between'>
          <span className='text-xs font-medium'>人工需反馈的字段</span>
          {(config.outputSchema?.length ?? 0) > 0 && (
            <span className='text-[11px] text-muted-foreground tabular-nums'>
              {config.outputSchema?.length} 个字段
            </span>
          )}
        </div>
        <SchemaBuilder
          addLabel='添加反馈字段'
          onChange={(nextSchema) => updateNodeOutputSchema(nodeId, nextSchema)}
          presets={[
            {
              label: '使用“审批结论 + 审批意见”',
              fields: APPROVAL_FORM_PRESET,
            },
          ]}
          schema={config.outputSchema ?? []}
        />
      </div>
    </FieldGroup>
  )
}
