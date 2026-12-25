import { useState } from 'react'
import { Check, FlaskConical, Pin, PinOff, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import type {
  BusinessNodeConfig,
  JsonValue,
  SchemaField,
} from '@workbench-workflow/contracts'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { AgentSessionInspector } from '@/features/agent-session/agent-session-inspector'
import * as api from '../api/workflows-api'
import {
  WORKFLOW_INPUT_PIN_KEY,
  extractSampleFields,
  formatSamplePreview,
  inferSchemaFromSample,
} from '../lib/data-pinning'
import {
  hasConfirmedRealTestRunInSession,
  markRealTestRunConfirmedInSession,
} from '../lib/test-safety'
import { useWorkflowEditorStore } from '../store/workflow-editor-store'

interface NodePinPanelProps {
  workflowId: string
  nodeId: string
  config: BusinessNodeConfig
}

const TYPE_LABELS: Record<SchemaField['type'], string> = {
  string: '文本',
  number: '数字',
  boolean: '布尔',
  object: '对象',
  array: '列表',
  datetime: '日期时间',
  file: '文件',
}

function StartInputPinSection({
  inputSchema,
}: {
  inputSchema: SchemaField[]
}) {
  const { pinnedSamples, pinNodeSample, unpinNodeSample } =
    useWorkflowEditorStore()
  const existing = pinnedSamples[WORKFLOW_INPUT_PIN_KEY] ?? {}
  const [draftValues, setDraftValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      inputSchema.map((field) => [
        field.name,
        existing[field.name] !== undefined ? String(existing[field.name]) : '',
      ])
    )
  )

  const isPinned = Boolean(pinnedSamples[WORKFLOW_INPUT_PIN_KEY])

  if (inputSchema.length === 0) {
    return (
      <Empty className='border py-6' data-testid='start-pin-panel'>
        <EmptyHeader>
          <EmptyMedia variant='icon'>
            <Pin className='size-4' />
          </EmptyMedia>
          <EmptyTitle className='text-xs'>暂无启动参数</EmptyTitle>
        </EmptyHeader>
      </Empty>
    )
  }

  const handlePin = () => {
    const sample: Record<string, unknown> = {}
    for (const field of inputSchema) {
      const raw = (draftValues[field.name] ?? '').trim()
      if (!raw) continue
      if (field.type === 'number') {
        const num = Number(raw)
        sample[field.name] = Number.isFinite(num) ? num : raw
      } else if (field.type === 'boolean') {
        sample[field.name] = raw === 'true' || raw === '是' || raw === '1'
      } else {
        sample[field.name] = raw
      }
    }
    if (Object.keys(sample).length === 0) {
      toast.error('请先填写至少一个样本值')
      return
    }
    pinNodeSample(WORKFLOW_INPUT_PIN_KEY, sample)
    toast.success('已固定启动输入样本')
  }

  return (
    <div className='flex flex-col gap-3' data-testid='start-pin-panel'>
      <div className='flex items-center justify-between gap-2'>
        <div className='flex items-center gap-1.5 text-xs font-medium'>
          <Pin className='size-3.5' />
          <span>启动输入样本</span>
          {isPinned && (
            <Badge className='px-1.5 py-0 text-[10px]' variant='secondary'>
              已固定
            </Badge>
          )}
        </div>
        {isPinned && (
          <Button
            onClick={() => {
              unpinNodeSample(WORKFLOW_INPUT_PIN_KEY)
              toast.success('已取消固定')
            }}
            size='sm'
            type='button'
            variant='ghost'
          >
            <PinOff className='size-3.5' />
            取消
          </Button>
        )}
      </div>
      <FieldGroup className='gap-2.5'>
        {inputSchema.map((field) => (
          <Field className='gap-1' key={field.name}>
            <FieldLabel className='text-xs' htmlFor={`pin-input-${field.name}`}>
              {field.description || field.name}
            </FieldLabel>
            <Input
              className='h-8 text-xs'
              id={`pin-input-${field.name}`}
              onChange={(event) =>
                setDraftValues((prev) => ({
                  ...prev,
                  [field.name]: event.target.value,
                }))
              }
              placeholder={field.name}
              value={draftValues[field.name] ?? ''}
            />
          </Field>
        ))}
      </FieldGroup>
      <Button
        className='w-full'
        data-testid='pin-start-sample-button'
        onClick={handlePin}
        size='sm'
        type='button'
        variant='outline'
      >
        <Pin className='size-3.5' />
        {isPinned ? '更新固定样本' : '固定输入样本'}
      </Button>
    </div>
  )
}

/**
 * 单步试跑与数据固定（Data Pinning）面板：
 * - 风险分级安全确认：同调试会话首次调用真实智能体时确认副作用风险，重复调试不再反复弹窗；
 * - 样本推断输出字段需用户预览确认，避免静默覆盖已有字段约定。
 */
export function NodePinPanel({
  workflowId,
  nodeId,
  config,
}: NodePinPanelProps) {
  const {
    canvas,
    business,
    pinnedSamples,
    pinNodeSample,
    unpinNodeSample,
    updateNodeOutputSchema,
  } = useWorkflowEditorStore()
  const [testing, setTesting] = useState(false)
  const [latestOutput, setLatestOutput] = useState<Record<
    string,
    unknown
  > | null>(null)
  const [lastTestRun, setLastTestRun] = useState<{
    runId: string
    taskId: string
  } | null>(null)
  const [showSafetyConfirm, setShowSafetyConfirm] = useState(false)
  const [pendingInferredSchema, setPendingInferredSchema] = useState<
    SchemaField[] | null
  >(null)

  if (config.kind === 'start') {
    return <StartInputPinSection inputSchema={config.inputSchema} />
  }

  if (
    config.kind !== 'agent' &&
    config.kind !== 'supervisor' &&
    config.kind !== 'human' &&
    config.kind !== 'join' &&
    config.kind !== 'loop'
  ) {
    return null
  }

  const pinnedData = pinnedSamples[nodeId] ?? null
  const activeSample = latestOutput ?? pinnedData
  const discoveredFields = extractSampleFields(activeSample, 2)
  const isPinned = Boolean(pinnedData)
  const hasRealAgentSideEffects =
    config.kind === 'agent' || config.kind === 'supervisor'

  const executeTestStep = async () => {
    setTesting(true)
    try {
      const startInput = (pinnedSamples[WORKFLOW_INPUT_PIN_KEY] ??
        {}) as Record<string, JsonValue>
      const started = await api.startDraftTestRun(workflowId, {
        input: startInput,
        nodeId,
        canvas,
        business,
      })

      let run = await api.getWorkflowRun(started.runId)
      for (let attempt = 0; attempt < 12; attempt += 1) {
        if (['COMPLETED', 'FAILED', 'TERMINATED'].includes(run.status)) {
          break
        }
        await new Promise((resolve) => window.setTimeout(resolve, 350))
        run = await api.getWorkflowRun(started.runId)
      }

      const task = run.tasks.find(
        (item) =>
          item.referenceTaskName?.replace(/(__\d+)+$/, '') === nodeId ||
          item.referenceTaskName === nodeId
      )
      if (task?.taskId) {
        setLastTestRun({ runId: started.runId, taskId: task.taskId })
      }
      const output =
        task?.outputData &&
        typeof task.outputData === 'object' &&
        !Array.isArray(task.outputData)
          ? (task.outputData as Record<string, unknown>)
          : run.output && typeof run.output === 'object'
            ? (run.output as Record<string, unknown>)
            : null

      if (!output || Object.keys(output).length === 0) {
        toast.info('试跑已完成，未返回结构化字段')
        return
      }
      setLatestOutput(output)
      toast.success('单步试跑完成')
    } catch (error) {
      toast.error(
        `试跑失败：${error instanceof Error ? error.message : String(error)}`
      )
    } finally {
      setTesting(false)
    }
  }

  const requestTestStep = () => {
    if (hasRealAgentSideEffects && !hasConfirmedRealTestRunInSession()) {
      setShowSafetyConfirm(true)
      return
    }
    void executeTestStep()
  }

  const handlePinOutput = () => {
    if (!activeSample) return
    pinNodeSample(nodeId, activeSample)
    toast.success('已固定输出样本')
  }

  const handleRequestSyncSchema = () => {
    if (!activeSample) return
    const inferred = inferSchemaFromSample(activeSample)
    if (inferred.length === 0) {
      toast.info('当前样本中没有可导入的顶层字段')
      return
    }
    setPendingInferredSchema(inferred)
  }

  const confirmSyncSchema = (mode: 'merge' | 'replace') => {
    if (!pendingInferredSchema || !activeSample) return
    const currentSchema =
      'outputSchema' in config && Array.isArray(config.outputSchema)
        ? config.outputSchema
        : []
    const nextSchema =
      mode === 'replace'
        ? pendingInferredSchema
        : [
            ...currentSchema,
            ...pendingInferredSchema.filter(
              (item) =>
                !currentSchema.some((existing) => existing.name === item.name)
            ),
          ]
    updateNodeOutputSchema(nodeId, nextSchema)
    pinNodeSample(nodeId, activeSample)
    setPendingInferredSchema(null)
    toast.success(`已更新输出结果（共 ${nextSchema.length} 个字段）`)
  }

  const existingOutputCount =
    'outputSchema' in config && Array.isArray(config.outputSchema)
      ? config.outputSchema.length
      : 0

  return (
    <div className='flex flex-col gap-3' data-testid='node-pin-panel'>
      <div className='flex items-center justify-between gap-2'>
        <div className='flex items-center gap-1.5 text-xs font-medium'>
          <Pin
            className={
              isPinned
                ? 'text-foreground size-3.5'
                : 'text-muted-foreground size-3.5'
            }
          />
          <span>输出样本</span>
          {isPinned && (
            <Badge className='px-1.5 py-0 text-[10px]' variant='secondary'>
              已固定
            </Badge>
          )}
        </div>
        <Button
          data-testid='test-single-step-button'
          disabled={testing}
          onClick={requestTestStep}
          size='sm'
          type='button'
          variant='outline'
        >
          {testing ? (
            <Spinner className='size-3.5' />
          ) : (
            <FlaskConical className='size-3.5' />
          )}
          {testing ? '试跑中…' : '试跑此步'}
        </Button>
      </div>

      {hasRealAgentSideEffects && (
        <p className='text-muted-foreground text-[11px] leading-snug'>
          单步试跑会调用真实智能体并可能触发外部工具副作用。
        </p>
      )}

      {!activeSample ? (
        <Empty className='border py-6'>
          <EmptyHeader>
            <EmptyMedia variant='icon'>
              <FlaskConical className='size-4' />
            </EmptyMedia>
            <EmptyTitle className='text-xs'>尚无样本输出</EmptyTitle>
          </EmptyHeader>
          <EmptyContent>
            <Button
              disabled={testing}
              onClick={requestTestStep}
              size='sm'
              type='button'
              variant='outline'
            >
              运行一次获取样本
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <div className='flex flex-col gap-2.5'>
          <div className='flex items-center justify-between gap-2'>
            <span className='text-muted-foreground text-xs tabular-nums'>
              {discoveredFields.length} 个字段
            </span>
            <ButtonGroup>
              {(!isPinned || latestOutput !== null) && (
                <Button
                  data-testid='pin-sample-button'
                  onClick={handlePinOutput}
                  size='sm'
                  type='button'
                  variant='default'
                >
                  <Check className='size-3.5' />
                  固定
                </Button>
              )}
              <Button
                data-testid='sync-schema-from-sample-button'
                onClick={handleRequestSyncSchema}
                size='sm'
                title='预览并导入输出结果字段'
                type='button'
                variant='outline'
              >
                <Sparkles className='size-3.5' />
                导入输出结果
              </Button>
              {isPinned && (
                <Button
                  aria-label='取消固定样本'
                  onClick={() => {
                    unpinNodeSample(nodeId)
                    setLatestOutput(null)
                    toast.success('已取消固定')
                  }}
                  size='icon-sm'
                  title='取消固定'
                  type='button'
                  variant='outline'
                >
                  <PinOff className='size-3.5' />
                </Button>
              )}
            </ButtonGroup>
          </div>

          <div
            className='bg-background max-h-56 divide-y overflow-auto rounded-md border text-xs'
            data-testid='pinned-sample-fields'
          >
            {discoveredFields.slice(0, 12).map((field) => (
              <div
                className='flex items-start justify-between gap-2 px-2.5 py-1.5'
                key={field.path.join('.')}
              >
                <span className='shrink-0 font-mono text-[11px] font-medium'>
                  {field.path.join('.')}
                </span>
                <span className='text-muted-foreground min-w-0 truncate text-right text-[11px]'>
                  {formatSamplePreview(field.sampleValue, 36)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {config.kind === 'agent' && lastTestRun && (
        <AgentSessionInspector
          headerExtra={
            <Badge className='px-1.5 py-0 text-[10px]' variant='outline'>
              单步试跑
            </Badge>
          }
          runId={lastTestRun.runId}
          taskId={lastTestRun.taskId}
        />
      )}

      {/* 风险分级安全确认：同一调试会话仅首次弹窗 */}
      <AlertDialog
        onOpenChange={setShowSafetyConfirm}
        open={showSafetyConfirm}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认执行单步试跑</AlertDialogTitle>
            <AlertDialogDescription>
              单步试跑将真实调用当前智能体，可能产生外部写入或调用副作用。本次调试会话确认后，重复试跑将不再反复弹窗。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                markRealTestRunConfirmedInSession()
                setShowSafetyConfirm(false)
                void executeTestStep()
              }}
            >
              确认试跑
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 从真实样本导入输出字段前的确认预览 */}
      <Dialog
        onOpenChange={(open) => {
          if (!open) setPendingInferredSchema(null)
        }}
        open={pendingInferredSchema !== null}
      >
        <DialogContent className='sm:max-w-md'>
          <DialogHeader>
            <DialogTitle>确认导入输出结果字段</DialogTitle>
            <DialogDescription>
              以下字段推断自当前真实试跑样本，确认后将写入本步骤的输出结果定义。
            </DialogDescription>
          </DialogHeader>
          <div className='max-h-56 divide-y overflow-auto rounded-md border text-xs'>
            {(pendingInferredSchema ?? []).map((field) => (
              <div
                className='flex items-center justify-between gap-2 px-3 py-2'
                key={field.name}
              >
                <span className='font-mono font-medium'>{field.name}</span>
                <span className='text-muted-foreground'>
                  {TYPE_LABELS[field.type] ?? field.type}
                </span>
              </div>
            ))}
          </div>
          <DialogFooter className='gap-2 sm:gap-2'>
            <Button
              onClick={() => setPendingInferredSchema(null)}
              size='sm'
              type='button'
              variant='outline'
            >
              取消
            </Button>
            {existingOutputCount > 0 ? (
              <>
                <Button
                  onClick={() => confirmSyncSchema('merge')}
                  size='sm'
                  type='button'
                  variant='outline'
                >
                  仅追加新字段
                </Button>
                <Button
                  onClick={() => confirmSyncSchema('replace')}
                  size='sm'
                  type='button'
                >
                  覆盖现有字段
                </Button>
              </>
            ) : (
              <Button
                onClick={() => confirmSyncSchema('replace')}
                size='sm'
                type='button'
              >
                确认导入
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
