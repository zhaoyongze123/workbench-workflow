import { useEffect, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import type { JsonValue, SchemaField } from '@workbench-workflow/contracts'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import * as opsApi from '@/features/operations/api'
import {
  initialRawValues,
  rawToStartInput,
  StartInputFields,
  type StartInputRaw,
} from '@/features/operations/start-input-form'
import * as workflowsApi from '@/features/workflows/api/workflows-api'
import {
  buildFireForm,
  setNestedValue,
  triggerTypeLabel,
} from './trigger-config'

interface TriggerFireDialogProps {
  trigger: opsApi.TriggerView
  onOpenChange: (open: boolean) => void
  onTriggered: () => void | Promise<void>
}

/**
 * “触发一次”弹窗：读取工作流开始节点定义与触发器输入设置，
 * 只让用户填写请求中真正需要提供的字段，不再手写整段 JSON。
 */
export function TriggerFireDialog({
  trigger,
  onOpenChange,
  onTriggered,
}: TriggerFireDialogProps) {
  const navigate = useNavigate()
  const [expectedVersion, setExpectedVersion] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [fields, setFields] = useState<SchemaField[]>([])
  const [entries, setEntries] = useState<
    Array<{ targetKey: string; path: string }>
  >([])
  const [raw, setRaw] = useState<StartInputRaw>({})
  const [showErrors, setShowErrors] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [firing, setFiring] = useState(false)

  useEffect(() => {
    let cancelled = false
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true)
    setExpectedVersion(null)
    setError(null)
    workflowsApi
      .getWorkflow(trigger.workflowId)
      .then((workflow) => {
        if (cancelled) return
        if (!workflow.publishedVersion || !workflow.publishedInputSchema) {
          throw new Error('请先发布工作流')
        }
        setExpectedVersion(workflow.publishedVersion)
        const form = buildFireForm(trigger, workflow.publishedInputSchema)
        setFields(form.fields)
        setEntries(form.entries)
        setRaw(initialRawValues(form.fields))
      })
      .catch((err) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : '读取正式版本失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [trigger])

  const conversion = rawToStartInput(fields, raw)

  const submit = async () => {
    if (!expectedVersion) return
    if (!conversion.valid) {
      setShowErrors(true)
      setError('请填写必填字段并修正格式错误')
      return
    }
    const payload: Record<string, JsonValue> = {}
    for (const entry of entries) {
      const value = conversion.value[entry.targetKey]
      if (value !== undefined) {
        setNestedValue(payload, entry.path, value)
      }
    }
    setFiring(true)
    setError(null)
    try {
      const result = await opsApi.fireTrigger(
        trigger.id,
        payload,
        expectedVersion
      )
      await onTriggered()
      onOpenChange(false)
      toast.success('已触发运行', {
        action: {
          label: '查看运行',
          onClick: () => {
            void navigate({
              to: '/executions',
              search: { runId: result.runId },
            })
          },
        },
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      await onTriggered()
    } finally {
      setFiring(false)
    }
  }

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open && firing) return
        onOpenChange(open)
      }}
      open
    >
      <DialogContent className='max-h-[85vh] overflow-y-auto sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle className='flex items-center gap-2'>
            <span>触发一次：{trigger.name}</span>
            <Badge variant='outline'>{triggerTypeLabel(trigger.type)}</Badge>
          </DialogTitle>
        </DialogHeader>
        {loading ? (
          <div className='flex flex-col gap-2'>
            <Skeleton className='h-10 w-full' />
            <Skeleton className='h-20 w-full' />
          </div>
        ) : !expectedVersion ? null : fields.length > 0 ? (
          <StartInputFields
            errors={conversion.errors}
            idPrefix='trigger-fire'
            onChange={setRaw}
            raw={raw}
            schema={fields}
            showErrors={showErrors}
          />
        ) : (
          <Alert>
            <AlertTitle>无需填写请求内容</AlertTitle>
            <AlertDescription>
              该触发器使用固定输入或没有输入字段，点击「触发运行」即可启动。
            </AlertDescription>
          </Alert>
        )}
        {error && (
          <Alert variant='destructive'>
            <AlertTitle>触发失败</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button
            disabled={firing}
            onClick={() => onOpenChange(false)}
            variant='outline'
          >
            取消
          </Button>
          <Button
            disabled={firing || loading || !expectedVersion}
            onClick={() => void submit()}
          >
            {firing && <Spinner data-icon='inline-start' />}
            触发运行
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
