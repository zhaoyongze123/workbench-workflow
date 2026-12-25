import { useMemo, useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  ArrowUpCircle,
  Check,
  Copy,
  Play,
} from 'lucide-react'
import { toast } from 'sonner'
import type { SchemaField } from '@workbench-workflow/contracts'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { InfoTooltip } from '@/components/info-tooltip'
import {
  Field,
  FieldError,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import {
  invokeCapability,
  openCapability,
  setCapabilityEnabled,
  upgradeCapability,
  type CapabilityView,
} from '@/features/operations/api'
import {
  invalidateRunData,
  queryKeys,
  useCapabilityCompatibilityQuery,
  useWorkflowCapabilitiesQuery,
} from '@/features/operations/queries'
import {
  initialRawValues,
  rawToStartInput,
  StartInputFields,
  type StartInputRaw,
} from '@/features/operations/start-input-form'

interface WorkflowCapabilitySectionProps {
  workflowId: string
  workflowName: string
  publishedVersion: number | null
}

function suggestCapabilityKey(workflowName: string, workflowId: string): string {
  const ascii = workflowName
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^[^a-z]+/, '')
  if (ascii.length >= 2) {
    return ascii.slice(0, 48)
  }
  const suffix = workflowId.replace(/[^a-z0-9]/gi, '').slice(0, 8).toLowerCase()
  return `wf-${suffix || 'cap'}`
}

function buildInvokeUrl(key: string): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : ''
  return `${origin}/api/open/capabilities/${encodeURIComponent(key)}/invoke`
}

function manifestToSchemaFields(capability: CapabilityView): SchemaField[] {
  return capability.manifest.inputSchema.map((field) => ({
    name: field.name,
    type:
      field.type === 'number' ||
      field.type === 'boolean' ||
      field.type === 'object' ||
      field.type === 'array'
        ? field.type
        : 'string',
    required: Boolean(field.required),
  }))
}

/**
 * 内聚在编辑器右侧属性面板中的「开放调用」运行配置：
 * - 草稿态静默禁用并提示需先发布
 * - 发布后通过 Switch 开启/停用对外调用，展示能力标识、绑定版本与复制调用接口
 * - 保留版本兼容性检查与一键升级、以及按需试调
 */
export function WorkflowCapabilitySection({
  workflowId,
  workflowName,
  publishedVersion,
}: WorkflowCapabilitySectionProps) {
  const queryClient = useQueryClient()
  const capabilitiesQuery = useWorkflowCapabilitiesQuery(workflowId)
  const capability = capabilitiesQuery.data?.[0] ?? null

  const compatibilityQuery = useCapabilityCompatibilityQuery(
    capability?.id ?? null,
    publishedVersion
  )
  const compatibility = compatibilityQuery.data ?? null

  const [creatingMode, setCreatingMode] = useState(false)
  const [keyInput, setKeyInput] = useState(() =>
    suggestCapabilityKey(workflowName, workflowId)
  )
  const [keyError, setKeyError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [toggling, setToggling] = useState(false)
  const [upgrading, setUpgrading] = useState(false)
  const [copiedUrl, setCopiedUrl] = useState(false)

  const [invokeOpen, setInvokeOpen] = useState(false)
  const [invokeRaw, setInvokeRaw] = useState<StartInputRaw>({})
  const [invokeShowErrors, setInvokeShowErrors] = useState(false)
  const [invoking, setInvoking] = useState(false)

  const isPublished = publishedVersion !== null
  const switchChecked = capability ? capability.enabled : creatingMode

  const invokeSchema = useMemo(
    () => (capability ? manifestToSchemaFields(capability) : []),
    [capability]
  )
  const invokeConversion = useMemo(
    () => rawToStartInput(invokeSchema, invokeRaw),
    [invokeSchema, invokeRaw]
  )

  const refreshCapabilities = async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: queryKeys.workflowCapabilities(workflowId),
      }),
      queryClient.invalidateQueries({ queryKey: queryKeys.capabilities }),
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
    ])
  }

  const handleToggle = async (checked: boolean) => {
    if (!isPublished) return

    if (!capability) {
      if (checked) {
        setKeyInput(suggestCapabilityKey(workflowName, workflowId))
        setKeyError(null)
        setCreatingMode(true)
      } else {
        setCreatingMode(false)
        setKeyError(null)
      }
      return
    }

    setToggling(true)
    try {
      await setCapabilityEnabled(capability.id, checked)
      await refreshCapabilities()
      toast.success(checked ? '已开启对外调用' : '已关闭对外调用')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setToggling(false)
    }
  }

  const handleCreateCapability = async (event: FormEvent) => {
    event.preventDefault()
    const trimmed = keyInput.trim()
    if (!/^[a-z][a-z0-9-_]{1,119}$/.test(trimmed)) {
      setKeyError('需小写字母开头，仅含小写字母、数字、-、_，至少 2 位')
      return
    }
    setKeyError(null)
    setSubmitting(true)
    try {
      await openCapability(workflowId, { key: trimmed, name: workflowName })
      await refreshCapabilities()
      setCreatingMode(false)
      toast.success(`已开放对外调用（v${publishedVersion}）`)
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  const handleUpgrade = async () => {
    if (!capability) return
    setUpgrading(true)
    try {
      const updated = await upgradeCapability(capability.id)
      await Promise.all([
        refreshCapabilities(),
        queryClient.invalidateQueries({
          queryKey: queryKeys.capabilityCompatibility(
            capability.id,
            publishedVersion
          ),
        }),
      ])
      toast.success(`已升级绑定版本至 v${updated.version}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setUpgrading(false)
    }
  }

  const handleCopyEndpoint = async () => {
    if (!capability) return
    const url = buildInvokeUrl(capability.key)
    try {
      await navigator.clipboard.writeText(url)
      setCopiedUrl(true)
      toast.success('已复制调用接口地址')
      window.setTimeout(() => setCopiedUrl(false), 1800)
    } catch {
      toast.error('复制失败')
    }
  }

  const openInvokeDialog = () => {
    if (!capability) return
    setInvokeRaw(initialRawValues(manifestToSchemaFields(capability)))
    setInvokeShowErrors(false)
    setInvokeOpen(true)
  }

  const handleInvokeSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (!capability) return
    setInvokeShowErrors(true)
    if (!invokeConversion.valid) return
    setInvoking(true)
    try {
      const started = await invokeCapability(
        capability.key,
        invokeConversion.value
      )
      await invalidateRunData(queryClient, started.runId)
      setInvokeOpen(false)
      toast.success(`调用已受理（v${started.workflowVersion}）`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setInvoking(false)
    }
  }

  return (
    <div
      className='flex flex-col gap-3'
      data-testid='workflow-capability-section'
    >
      <div className='flex items-center justify-between gap-3'>
        <div className='flex items-center gap-1'>
          <span className='text-xs font-medium'>开放调用</span>
          <InfoTooltip content='允许授权的外部应用调用此工作流' />
        </div>
        <Switch
          aria-label='开放调用'
          checked={switchChecked}
          data-testid='capability-open-switch'
          disabled={!isPublished || toggling || submitting || capabilitiesQuery.isLoading}
          onCheckedChange={(checked) => void handleToggle(checked)}
        />
      </div>

      {!isPublished ? (
        <p className='text-xs text-muted-foreground'>
          发布工作流后可开启对外调用
        </p>
      ) : !capability && creatingMode ? (
        <form
          className='flex flex-col gap-3 rounded-md border bg-muted/20 p-3'
          onSubmit={(event) => void handleCreateCapability(event)}
        >
          <Field className='gap-1.5'>
            <div className='flex items-center gap-1'>
              <FieldLabel className='text-xs' htmlFor='capability-key-input'>
                能力标识
              </FieldLabel>
              <InfoTooltip
                content={`绑定当前已发布版本 v${publishedVersion}，外部应用通过该标识调用`}
              />
            </div>
            <Input
              className='h-8 font-mono text-xs'
              data-testid='capability-key-input'
              disabled={submitting}
              id='capability-key-input'
              onChange={(event) => {
                setKeyInput(event.target.value)
                setKeyError(null)
              }}
              placeholder='例如 daily-report'
              value={keyInput}
            />
            {keyError && <FieldError>{keyError}</FieldError>}
          </Field>
          <div className='flex items-center justify-end gap-2'>
            <Button
              disabled={submitting}
              onClick={() => {
                setCreatingMode(false)
                setKeyError(null)
              }}
              size='sm'
              type='button'
              variant='ghost'
            >
              取消
            </Button>
            <Button
              data-testid='capability-create-submit'
              disabled={submitting}
              size='sm'
              type='submit'
            >
              {submitting && <Spinner data-icon='inline-start' />}
              确认开启
            </Button>
          </div>
        </form>
      ) : capability ? (
        <div className='flex flex-col gap-3 rounded-md border bg-muted/20 p-3'>
          <div className='flex flex-col gap-2 text-xs'>
            <div className='flex items-center justify-between gap-2'>
              <span className='text-muted-foreground'>能力标识</span>
              <span
                className='truncate font-mono font-medium'
                data-testid='capability-key-value'
              >
                {capability.key}
              </span>
            </div>

            <div className='flex items-center justify-between gap-2'>
              <span className='text-muted-foreground'>绑定版本</span>
              <div className='flex items-center gap-2 tabular-nums'>
                <span
                  className='font-medium'
                  data-testid='capability-bound-version'
                >
                  v{capability.version}
                </span>
                {compatibility?.needsUpgrade &&
                  compatibility.currentVersion !== null &&
                  compatibility.compatible && (
                    <Button
                      className='h-6 px-2 text-[11px]'
                      data-testid='capability-upgrade-button'
                      disabled={upgrading}
                      onClick={() => void handleUpgrade()}
                      size='sm'
                      type='button'
                      variant='outline'
                    >
                      {upgrading ? (
                        <Spinner className='size-3' />
                      ) : (
                        <ArrowUpCircle className='size-3' />
                      )}
                      升级至 v{compatibility.currentVersion}
                    </Button>
                  )}
              </div>
            </div>

            {!capability.enabled && (
              <div className='text-[11px] text-amber-600 dark:text-amber-400'>
                当前已停用，外部调用请求将被拒绝
              </div>
            )}

            {compatibility?.needsUpgrade &&
              !compatibility.compatible &&
              compatibility.differences.length > 0 && (
                <div
                  className='flex items-start gap-1.5 rounded-md border border-amber-500/30 bg-amber-500/5 px-2.5 py-2 text-[11px] text-amber-700 dark:text-amber-400'
                  data-testid='capability-incompatible-notice'
                >
                  <AlertTriangle className='mt-0.5 size-3.5 shrink-0' />
                  <div className='flex flex-col gap-0.5'>
                    <span className='font-medium'>
                      新版本 v{compatibility.currentVersion ?? '—'} 存在不兼容变更
                    </span>
                    {compatibility.differences.map((diff) => (
                      <span key={diff}>{diff}</span>
                    ))}
                  </div>
                </div>
              )}
          </div>

          <div className='flex items-center gap-2'>
            <Button
              className='flex-1'
              data-testid='capability-copy-endpoint-button'
              onClick={() => void handleCopyEndpoint()}
              size='sm'
              type='button'
              variant='outline'
            >
              {copiedUrl ? (
                <Check className='size-3.5' data-icon='inline-start' />
              ) : (
                <Copy className='size-3.5' data-icon='inline-start' />
              )}
              {copiedUrl ? '已复制接口' : '复制调用接口'}
            </Button>
            {capability.enabled && (
              <Button
                aria-label='试调接口'
                data-testid='capability-invoke-test-button'
                onClick={openInvokeDialog}
                size='sm'
                title='使用当前绑定版本试调'
                type='button'
                variant='ghost'
              >
                <Play className='size-3.5' />
                试调
              </Button>
            )}
          </div>
        </div>
      ) : null}

      <Dialog onOpenChange={setInvokeOpen} open={invokeOpen}>
        <DialogContent className='sm:max-w-md'>
          <DialogHeader>
            <DialogTitle>试调对外接口</DialogTitle>
            <DialogDescription>
              将通过能力标识 <span className='font-mono'>{capability?.key}</span>（v
              {capability?.version}）发起一次运行。
            </DialogDescription>
          </DialogHeader>
          <form
            className='flex flex-col gap-4'
            onSubmit={(event) => void handleInvokeSubmit(event)}
          >
            {invokeSchema.length > 0 ? (
              <StartInputFields
                disabled={invoking}
                errors={invokeConversion.errors}
                idPrefix='cap-invoke'
                onChange={setInvokeRaw}
                raw={invokeRaw}
                schema={invokeSchema}
                showErrors={invokeShowErrors}
              />
            ) : (
              <p className='text-xs text-muted-foreground'>
                该能力无需必填入参，点击下方按钮即可直接调用。
              </p>
            )}
            <DialogFooter>
              <Button
                disabled={invoking}
                onClick={() => setInvokeOpen(false)}
                type='button'
                variant='outline'
              >
                取消
              </Button>
              <Button disabled={invoking} type='submit'>
                {invoking && <Spinner data-icon='inline-start' />}
                发起调用
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
