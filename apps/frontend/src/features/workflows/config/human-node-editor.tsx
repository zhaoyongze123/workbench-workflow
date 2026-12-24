import { AlertTriangle, Plus, X } from 'lucide-react'
import { useState } from 'react'
import type {
  BusinessNodeConfig,
  HumanNodeMode,
  SchemaField,
} from '@workbench-workflow/contracts'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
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

const INPUT_FORM_PRESET: SchemaField[] = [
  {
    name: 'supplement',
    type: 'string',
    required: true,
    description: '补充的业务信息',
  },
  {
    name: 'remark',
    type: 'string',
    required: false,
    description: '备注说明',
  },
]

const HUMAN_MODE_META: Record<
  HumanNodeMode,
  { label: string; description: string }
> = {
  approval: {
    label: '审批确认',
    description: '用于业务审批或风控放行，建议下游连接「条件分支」根据审批结果路由。',
  },
  input: {
    label: '信息补充',
    description: '用于人工补录缺失参数、客户资料或审核依据，提交后自动传递下游。',
  },
  action: {
    label: '人工处理',
    description: '用于线下核查、人工操作回执或异常处理确认。',
  },
}

/**
 * 人工节点配置：
 * - 三类业务形态（审批确认 / 信息补充 / 人工处理）
 * - 待办标题 + 处理说明（支持 @ 变量引用）
 * - 授权处理角色与指定处理人（诚实暴露目录未开放，绝不编造虚假组织架构）
 * - 人工需反馈的结构化字段（服务端严格按此 Schema 校验提交数据）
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
  const [userDraft, setUserDraft] = useState('')

  const mode: HumanNodeMode = config.mode ?? 'approval'
  const roles = config.assigneeRoles.filter((r) => r.trim().length > 0)
  const users = (config.assigneeUsers ?? []).filter((u) => u.trim().length > 0)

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

  const addUser = () => {
    const trimmed = userDraft.trim()
    if (!trimmed) return
    if (users.includes(trimmed)) {
      setUserDraft('')
      return
    }
    updateNodeConfig(nodeId, {
      ...config,
      assigneeUsers: [...users, trimmed],
    })
    setUserDraft('')
  }

  const removeUser = (target: string) => {
    updateNodeConfig(nodeId, {
      ...config,
      assigneeUsers: users.filter((item) => item !== target),
    })
  }

  return (
    <FieldGroup className='gap-4' data-testid='human-node-editor'>
      <Field className='gap-1.5'>
        <FieldLabel className='text-xs'>人工处理类型</FieldLabel>
        <ToggleGroup
          className='grid w-full grid-cols-3'
          onValueChange={(value) => {
            if (value === 'approval' || value === 'input' || value === 'action') {
              updateNodeConfig(nodeId, { ...config, mode: value })
            }
          }}
          size='sm'
          type='single'
          value={mode}
          variant='outline'
        >
          <ToggleGroupItem className='text-xs' value='approval'>
            审批确认
          </ToggleGroupItem>
          <ToggleGroupItem className='text-xs' value='input'>
            信息补充
          </ToggleGroupItem>
          <ToggleGroupItem className='text-xs' value='action'>
            人工处理
          </ToggleGroupItem>
        </ToggleGroup>
        <FieldDescription className='text-[11px]'>
          {HUMAN_MODE_META[mode].description}
        </FieldDescription>
      </Field>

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
          placeholder='例如：终审对外发布文案'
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
          placeholder='展示给处理人的背景信息，输入 @ 可插入上游结果'
          rows={3}
          value={config.description ?? ''}
        />
      </Field>

      <Field className='gap-1.5'>
        <div className='flex items-center justify-between gap-2'>
          <FieldLabel className='text-xs' htmlFor='human-role-input'>
            授权处理角色
            {users.length === 0 && <span className='text-destructive'>*</span>}
          </FieldLabel>
          <span
            className='inline-flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400'
            data-testid='human-roles-unverified-badge'
          >
            <AlertTriangle className='size-3' />
            目录未校验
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
              <Badge
                className='gap-1 pr-1 font-normal'
                key={role}
                variant='secondary'
              >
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
      </Field>

      <Field className='gap-1.5'>
        <FieldLabel className='text-xs' htmlFor='human-user-input'>
          指定处理人（可选）
        </FieldLabel>
        <div className='flex items-center gap-1.5'>
          <Input
            className='h-8 min-w-0 flex-1 text-xs'
            id='human-user-input'
            onChange={(event) => setUserDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                addUser()
              }
            }}
            placeholder='输入 Workbench 用户 ID 或账号，按回车添加'
            value={userDraft}
          />
          <Button
            className='h-8 px-2.5 text-xs'
            disabled={userDraft.trim().length === 0}
            onClick={addUser}
            size='sm'
            type='button'
            variant='outline'
          >
            <Plus className='size-3.5' />
            添加
          </Button>
        </div>

        {users.length > 0 && (
          <div className='flex flex-wrap gap-1.5 pt-1'>
            {users.map((user) => (
              <Badge
                className='gap-1 pr-1 font-normal'
                key={user}
                variant='outline'
              >
                <span className='max-w-40 truncate'>{user}</span>
                <button
                  aria-label={`移除处理人 ${user}`}
                  className='rounded-sm p-0.5 text-muted-foreground hover:bg-background/60 hover:text-foreground'
                  onClick={() => removeUser(user)}
                  type='button'
                >
                  <X className='size-3' />
                </button>
              </Badge>
            ))}
          </div>
        )}

        <p className='text-[11px] leading-relaxed text-muted-foreground'>
          Workbench 组织与角色目录接口暂未开放，当前无法自动核验账号或角色是否存在；运行时后端仍将按此处配置执行提交鉴权与字段校验。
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
            {
              label: '使用“信息补充表单”',
              fields: INPUT_FORM_PRESET,
            },
          ]}
          schema={config.outputSchema ?? []}
        />
      </div>
    </FieldGroup>
  )
}
