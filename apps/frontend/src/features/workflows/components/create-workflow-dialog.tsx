import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import {
  ArrowRight,
  FileText,
  GitBranch,
  GitFork,
  Repeat,
  Sparkles,
  UserCheck,
  type LucideIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Field,
  FieldContent,
  FieldGroup,
  FieldLabel,
  FieldTitle,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Spinner } from '@/components/ui/spinner'
import { invalidateWorkflowData } from '@/features/operations/queries'
import * as api from '../api/workflows-api'
import {
  WORKFLOW_SCENARIOS,
  buildScenarioDraft,
  getWorkflowScenarioById,
  resolveSuggestedScenarioName,
  type WorkflowScenarioIconKey,
  type WorkflowScenarioId,
} from '../lib/workflow-scenarios'

const SCENARIO_ICONS: Record<WorkflowScenarioIconKey, LucideIcon> = {
  'file-text': FileText,
  'git-fork': GitFork,
  'user-check': UserCheck,
  'git-branch': GitBranch,
  repeat: Repeat,
  sparkles: Sparkles,
}

interface CreateWorkflowDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  defaultScenarioId?: WorkflowScenarioId
}

/**
 * 统一场景初始化建流弹窗：使用官方 shadcn RadioGroup + Field Choice Cards 模式，
 * 按业务场景一键初始化完整可运行的工作流草稿。
 */
export function CreateWorkflowDialog({
  open,
  onOpenChange,
  defaultScenarioId = 'daily-report',
}: CreateWorkflowDialogProps) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [scenarioId, setScenarioId] =
    useState<WorkflowScenarioId>(defaultScenarioId)
  const [name, setName] = useState(
    () => getWorkflowScenarioById(defaultScenarioId).defaultWorkflowName
  )
  const [creating, setCreating] = useState(false)

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setScenarioId(defaultScenarioId)
      setName(getWorkflowScenarioById(defaultScenarioId).defaultWorkflowName)
    }
    onOpenChange(nextOpen)
  }

  const handleScenarioChange = (nextValue: string) => {
    const nextScenarioId = nextValue as WorkflowScenarioId
    setName((prevName) =>
      resolveSuggestedScenarioName(prevName, scenarioId, nextScenarioId)
    )
    setScenarioId(nextScenarioId)
  }

  const handleCreate = async () => {
    const trimmed = name.trim()
    if (!trimmed) {
      toast.error('请填写工作流名称')
      return
    }
    setCreating(true)
    try {
      const draft = buildScenarioDraft(scenarioId)
      const created = await api.createWorkflow({
        name: trimmed,
        ...draft,
      })
      await invalidateWorkflowData(queryClient)
      toast.success('已按场景初始化工作流')
      onOpenChange(false)
      await navigate({
        to: '/workflows/$workflowId',
        params: { workflowId: created.id },
      })
    } catch (err) {
      toast.error(
        `创建失败：${err instanceof Error ? err.message : String(err)}`
      )
    } finally {
      setCreating(false)
    }
  }

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent className='sm:max-w-2xl'>
        <DialogHeader>
          <DialogTitle>新建工作流</DialogTitle>
        </DialogHeader>

        <FieldGroup className='gap-5'>
          <Field className='gap-2'>
            <FieldLabel>选择初始化场景</FieldLabel>
            <RadioGroup
              className='grid gap-2.5 sm:grid-cols-2'
              onValueChange={handleScenarioChange}
              value={scenarioId}
            >
              {WORKFLOW_SCENARIOS.map((scenario) => {
                const Icon = SCENARIO_ICONS[scenario.icon]
                const inputId = `workflow-scenario-${scenario.id}`
                return (
                  <FieldLabel
                    className='cursor-pointer font-normal transition-colors hover:bg-muted/40'
                    data-testid={`scenario-card-${scenario.id}`}
                    htmlFor={inputId}
                    key={scenario.id}
                  >
                    <Field
                      className='items-start gap-2.5 !p-3'
                      orientation='horizontal'
                    >
                      <div className='mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border bg-muted/50 text-foreground'>
                        <Icon className='size-3.5' />
                      </div>
                      <FieldContent className='min-w-0 gap-1.5'>
                        <div className='flex items-center justify-between gap-2'>
                          <FieldTitle className='truncate text-sm'>
                            {scenario.name}
                          </FieldTitle>
                          <Badge
                            className='shrink-0 px-1.5 py-0 text-[10px] font-normal'
                            variant='secondary'
                          >
                            {scenario.patternLabel}
                          </Badge>
                        </div>
                        <div className='flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground'>
                          {scenario.stepsPreview.map((step, index) => (
                            <span
                              className='inline-flex items-center gap-1'
                              key={`${scenario.id}-${step}-${index}`}
                            >
                              {index > 0 && (
                                <ArrowRight className='size-2.5 shrink-0 opacity-60' />
                              )}
                              <span>{step}</span>
                            </span>
                          ))}
                        </div>
                      </FieldContent>
                      <RadioGroupItem
                        className='mt-0.5 shrink-0'
                        id={inputId}
                        value={scenario.id}
                      />
                    </Field>
                  </FieldLabel>
                )
              })}
            </RadioGroup>
          </Field>

          <Field className='gap-1.5'>
            <FieldLabel htmlFor='create-workflow-name'>工作流名称</FieldLabel>
            <Input
              id='create-workflow-name'
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !creating) {
                  void handleCreate()
                }
              }}
              placeholder='例如：每日运营日报生成'
              value={name}
            />
          </Field>
        </FieldGroup>

        <DialogFooter>
          <Button
            disabled={creating}
            onClick={() => onOpenChange(false)}
            type='button'
            variant='outline'
          >
            取消
          </Button>
          <Button
            data-testid='confirm-create-workflow-button'
            disabled={creating}
            onClick={() => void handleCreate()}
            type='button'
          >
            {creating && <Spinner data-icon='inline-start' />}
            创建并进入编辑
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
