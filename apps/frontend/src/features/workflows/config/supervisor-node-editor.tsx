import { AlertCircle, Check, ChevronsUpDown, X } from 'lucide-react'
import { useState } from 'react'
import type { BusinessNodeConfig } from '@workbench-workflow/contracts'
import { InfoTooltip } from '@/components/info-tooltip'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import {
  Field,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { useAgentsQuery } from '@/features/operations/queries'
import { cn } from '@/lib/utils'
import { SchemaBuilder } from '../components/schema-builder'
import { TemplateBadgeTextarea } from '../components/template-badge-textarea'
import { useWorkflowEditorStore } from '../store/workflow-editor-store'
import { AgentReferenceList } from '../components/agent-reference-list'

type SupervisorConfig = Extract<BusinessNodeConfig, { kind: 'supervisor' }>

/**
 * 多智能体调度节点配置：
 * - 协调目标（支持 @ 变量引用与实时样本预览）
 * - 可调遣的智能体（官方 Popover + Command 多选，基于真实平台目录）
 * - 最大协作步数（极简数字输入，不用 Slider）
 * - 输出结果（与 Agent 节点一致，直接位于主配置区）
 */
export function SupervisorNodeEditor({
  workflowId,
  nodeId,
  config,
}: {
  workflowId: string
  nodeId: string
  config: SupervisorConfig
}) {
  const { updateNodeConfig, updateNodeOutputSchema } = useWorkflowEditorStore()
  const agentsQuery = useAgentsQuery()
  const [pickerOpen, setPickerOpen] = useState(false)

  const agents = agentsQuery.data ?? []
  const agentMap = new Map(agents.map((item) => [item.code, item]))
  const selectedCodes = config.allowedAgents.filter(
    (code) => code.trim().length > 0
  )

  const toggleAgent = (code: string) => {
    const exists = selectedCodes.includes(code)
    const next = exists
      ? selectedCodes.filter((item) => item !== code)
      : [...selectedCodes, code]
    updateNodeConfig(nodeId, { ...config, allowedAgents: next })
  }

  return (
    <FieldGroup className='gap-4' data-testid='supervisor-node-editor'>
      <p className='text-xs leading-relaxed text-muted-foreground'>
        Supervisor 按所选顺序轮流调度智能体，达到轮次上限或提前完成目标时停止；写明协作目标和最终输出。
      </p>
      <Field className='gap-1.5'>
        <FieldLabel className='text-xs' htmlFor='supervisor-goal'>
          协调目标
          <span className='text-destructive'>*</span>
        </FieldLabel>
        <TemplateBadgeTextarea
          id='supervisor-goal'
          onChange={(goal) => updateNodeConfig(nodeId, { ...config, goal })}
          placeholder='说明需要多智能体共同达成的目标，输入 @ 可引用上游数据'
          rows={4}
          value={config.goal}
        />
      </Field>

      <Field className='gap-1.5'>
        <div className='flex items-center justify-between gap-2'>
          <FieldLabel className='text-xs'>
            可调遣的智能体
            <span className='text-destructive'>*</span>
          </FieldLabel>
          <AgentReferenceList
            agentCodes={selectedCodes}
            nodeId={nodeId}
            workflowId={workflowId}
          />
        </div>

        <Popover onOpenChange={setPickerOpen} open={pickerOpen}>
          <PopoverTrigger asChild>
            <Button
              aria-expanded={pickerOpen}
              className='h-8 w-full justify-between px-2.5 text-xs font-normal'
              data-testid='supervisor-agent-multiselect'
              role='combobox'
              type='button'
              variant='outline'
            >
              <span className='truncate text-muted-foreground'>
                {selectedCodes.length > 0
                  ? `已选 ${selectedCodes.length} 个智能体，点击增减`
                  : agentsQuery.isLoading
                    ? '加载智能体目录中…'
                    : '选择可参与协作的智能体'}
              </span>
              <ChevronsUpDown className='ml-1 size-3.5 shrink-0 opacity-50' />
            </Button>
          </PopoverTrigger>
          <PopoverContent align='start' className='w-72 p-0'>
            <Command>
              <CommandInput className='h-8 text-xs' placeholder='搜索智能体…' />
              <CommandList>
                <CommandEmpty className='py-4 text-center text-xs text-muted-foreground'>
                  {agentsQuery.isError
                    ? '加载智能体目录失败'
                    : '未找到可用智能体'}
                </CommandEmpty>
                <CommandGroup>
                  {agents.map((agent) => {
                    const checked = selectedCodes.includes(agent.code)
                    return (
                      <CommandItem
                        key={agent.code}
                        onSelect={() => toggleAgent(agent.code)}
                        value={`${agent.name} ${agent.code}`}
                      >
                        <Check
                          className={cn(
                            'size-3.5 shrink-0',
                            checked ? 'opacity-100' : 'opacity-0'
                          )}
                        />
                        <div className='min-w-0 flex-1'>
                          <div className='truncate text-xs font-medium'>
                            {agent.name}
                          </div>
                          {agent.description && (
                            <div className='truncate text-[11px] text-muted-foreground'>
                              {agent.description}
                            </div>
                          )}
                        </div>
                      </CommandItem>
                    )
                  })}
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>

        {selectedCodes.length > 0 && (
          <div className='flex flex-wrap gap-1.5 pt-1'>
            {selectedCodes.map((code) => {
              const info = agentMap.get(code)
              const missingInCatalog = !agentsQuery.isLoading && !info
              return (
                <Badge
                  className={cn(
                    'gap-1 pr-1 font-normal',
                    missingInCatalog && 'border-amber-500/50 text-amber-700 dark:text-amber-400'
                  )}
                  key={code}
                  variant='secondary'
                >
                  {missingInCatalog && <AlertCircle className='size-3' />}
                  <span className='max-w-36 truncate'>
                    {info ? info.name : code}
                  </span>
                  <button
                    aria-label={`移除 ${info ? info.name : code}`}
                    className='rounded-sm p-0.5 text-muted-foreground hover:bg-background/60 hover:text-foreground'
                    onClick={() => toggleAgent(code)}
                    type='button'
                  >
                    <X className='size-3' />
                  </button>
                </Badge>
              )
            })}
          </div>
        )}
      </Field>

      <Field className='gap-1.5'>
        <div className='flex items-center gap-1'>
          <FieldLabel className='text-xs' htmlFor='supervisor-max-steps'>
            最大协作步数
          </FieldLabel>
          <InfoTooltip content='达到上限后自动收敛并输出当前结果。' />
        </div>
        <Input
          className='h-8 tabular-nums'
          id='supervisor-max-steps'
          max={100}
          min={1}
          onChange={(event) => {
            const parsed = Number(event.target.value)
            if (Number.isFinite(parsed) && parsed >= 1) {
              updateNodeConfig(nodeId, {
                ...config,
                maxSteps: Math.min(100, Math.floor(parsed)),
              })
            }
          }}
          type='number'
          value={config.maxSteps}
        />
      </Field>

      <div className='flex flex-col gap-1.5'>
        <div className='flex items-center justify-between'>
          <span className='text-xs font-medium'>输出结果</span>
          {(config.outputSchema?.length ?? 0) > 0 && (
            <span className='text-[11px] text-muted-foreground tabular-nums'>
              {config.outputSchema?.length} 个字段
            </span>
          )}
        </div>
        <SchemaBuilder
          addLabel='添加输出字段'
          onChange={(nextSchema) => updateNodeOutputSchema(nodeId, nextSchema)}
          schema={config.outputSchema ?? []}
        />
      </div>
    </FieldGroup>
  )
}
