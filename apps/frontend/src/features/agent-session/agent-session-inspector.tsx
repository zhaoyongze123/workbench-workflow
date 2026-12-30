import { useEffect, useState, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { motion } from 'motion/react'
import { EASE_SMOOTH, ShimmerText } from '@/components/motion'
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Download,
  FileText,
  Loader2,
  Lock,
  RefreshCw,
  Wrench,
} from 'lucide-react'
import { apiRequest } from '@/lib/api-client'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import {
  Bubble,
  BubbleContent,
} from '@/components/ui/bubble'
import { Button } from '@/components/ui/button'
import {
  Message,
  MessageContent,
  MessageHeader,
} from '@/components/ui/message'
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@/components/ui/message-scroller'
import { Spinner } from '@/components/ui/spinner'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@/components/ui/trace'
import { RichResultView, isArtifactList } from '@/components/rich-result-view'
import { durationBetween, formatDateTime, formatDuration } from '@/features/operations/run-status'
import { cn } from '@/lib/utils'
import {
  isTurnRunningStatus,
  resolveTurnDisplayAnswer,
  type AgentSessionTurnView,
  type AgentToolTraceItem,
} from './agent-session-reducer'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { agentInputSizeHint } from './agent-input-size'
import { useAgentSession } from './use-agent-session'

export interface AgentSessionInspectorProps {
  runId: string
  taskId: string
  enabled?: boolean
  fieldLabels?: Record<string, string>
  /** 顶部状态栏右侧扩展插槽（如「单步试跑」徽标） */
  headerExtra?: ReactNode
  /** 底部操作栏扩展插槽（如「固定为下游样本」按钮） */
  footerSlot?: ReactNode
  className?: string
}

function ToolTraceRow({ tool }: { tool: AgentToolTraceItem }) {
  const [open, setOpen] = useState(tool.status === 'failed')
  const statusProp =
    tool.status === 'running'
      ? 'running'
      : tool.status === 'failed'
        ? 'error'
        : undefined
  const hasDetails =
    tool.arguments !== undefined ||
    tool.resultContent !== undefined ||
    tool.resultDetails !== undefined ||
    Boolean(tool.actionKey) ||
    Boolean(tool.errorCode) ||
    Boolean(tool.errorMessage) ||
    (typeof tool.resultImageCount === 'number' && tool.resultImageCount > 0)

  const durationText =
    typeof tool.durationMs === 'number' ? formatDuration(tool.durationMs) : null
  const statusLabel =
    tool.status === 'running'
      ? '调用中'
      : tool.status === 'failed'
        ? [tool.errorCode, '失败'].filter(Boolean).join(' · ')
        : ['已完成', durationText].filter(Boolean).join(' · ')

  const line = (
    <TraceLine status={statusProp}>
      <TraceIcon>
        {tool.status === 'running' ? (
          <Loader2 className='animate-spin' />
        ) : tool.status === 'failed' ? (
          <AlertCircle />
        ) : (
          <Wrench />
        )}
      </TraceIcon>
      <TraceTitle>{tool.displayName || tool.toolKey}</TraceTitle>
      <TraceDescription>{statusLabel}</TraceDescription>
    </TraceLine>
  )

  if (!hasDetails) {
    return line
  }

  return (
    <TraceCollapsible onOpenChange={setOpen} open={open}>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <div className='space-y-2 text-xs'>
          {tool.actionKey && (
            <p className='truncate font-mono text-[11px] text-muted-foreground'>
              Action: {tool.actionKey}
            </p>
          )}
          {typeof tool.resultImageCount === 'number' &&
            tool.resultImageCount > 0 && (
              <p className='text-[11px] text-muted-foreground'>
                返回图片：{tool.resultImageCount} 张
              </p>
            )}
          {(tool.errorCode || tool.errorMessage) && (
            <p className='text-destructive'>
              {[tool.errorCode, tool.errorMessage].filter(Boolean).join(' · ')}
            </p>
          )}
          {tool.arguments && (
            <pre className='max-h-36 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-[11px]'>
              {JSON.stringify(tool.arguments, null, 2)}
            </pre>
          )}
          {tool.resultContent && (
            <pre className='max-h-36 overflow-auto rounded-md border bg-background p-2 font-mono text-[11px]'>
              {tool.resultContent}
            </pre>
          )}
        </div>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

function TurnExecutionTrace({
  turn,
  tools,
  running,
}: {
  turn: AgentSessionTurnView
  tools: AgentToolTraceItem[]
  running: boolean
}) {
  const [manualOpen, setManualOpen] = useState<boolean | null>(null)
  const open = manualOpen ?? running
  const duration = durationBetween(turn.startedAt, turn.endedAt)
  const failed = turn.status === 'failed'

  if (!running && tools.length === 0 && !turn.modelName && duration === null) {
    return null
  }

  const summaryTitle = running
    ? tools.length > 0
      ? `正在执行 · 已调用 ${tools.length} 个工具`
      : 'Agent 正在执行…'
    : failed
      ? '执行异常'
      : tools.length > 0
        ? `已完成 ${tools.length} 次工具调用`
        : '执行完成'

  return (
    <Trace className='px-1'>
      <TraceCollapsible onOpenChange={setManualOpen} open={open}>
        <TraceCollapsibleTrigger>
          <TraceLine status={running ? 'running' : failed ? 'error' : undefined}>
            <TraceIcon>
              {running ? (
                <Loader2 className='animate-spin' />
              ) : failed ? (
                <AlertCircle />
              ) : (
                <CheckCircle2 className='text-emerald-600' />
              )}
            </TraceIcon>
            <TraceTitle className='text-xs'>{summaryTitle}</TraceTitle>
            {duration !== null && (
              <TraceDescription className='text-xs'>
                {formatDuration(duration)}
              </TraceDescription>
            )}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <div className='flex flex-col gap-1.5 text-xs'>
            {turn.modelName && (
              <span className='text-muted-foreground text-[11px]'>
                模型：{turn.modelName}
              </span>
            )}
            {tools.map((tool) => (
              <ToolTraceRow key={tool.toolCallId} tool={tool} />
            ))}
            {tools.length === 0 && running && (
              <span className='text-muted-foreground text-[11px]'>
                等待平台实时事件…
              </span>
            )}
          </div>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}

function extractTurnArtifacts(
  outputData: Record<string, unknown> | null
): Record<string, unknown> | null {
  if (!outputData) return null
  const matched: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(outputData)) {
    if (isArtifactList(value)) {
      matched[key] = value
    }
  }
  return Object.keys(matched).length > 0 ? matched : null
}

/**
 * 统一 Agent 只读会话观察器（Session Inspector）：
 * - 基于官方 shadcn AI Elements（MessageScroller / Message / Bubble / Trace）构建；
 * - 使用容器查询（@container）自适应执行中心宽屏与编辑器窄侧栏；
 * - 零业务模式分支，通过 headerExtra / footerSlot 统一服务正式执行、草稿测试与单步试跑。
 */
export function AgentSessionInspector({
  runId,
  taskId,
  enabled = true,
  fieldLabels,
  headerExtra,
  footerSlot,
  className,
}: AgentSessionInspectorProps) {
  const { state, loading, error, streaming, reload } = useAgentSession(
    runId,
    taskId,
    enabled
  )
  const [tab, setTab] = useState<'session' | 'input' | 'output' | 'artifacts'>(
    'session'
  )
  const [platformOutputs, setPlatformOutputs] = useState<
    Array<{
      outputId: string
      name: string
      mimeType?: string
      sizeBytes?: number
      createdAt?: string
    }>
  >([])

  useEffect(() => {
    if (!enabled || !runId || !taskId || tab !== 'artifacts') return
    let cancelled = false
    void apiRequest<{
      items: Array<{
        outputId: string
        name: string
        mimeType?: string
        sizeBytes?: number
        createdAt?: string
      }>
    }>(
      `/api/runs/${encodeURIComponent(runId)}/tasks/${encodeURIComponent(taskId)}/outputs`
    )
      .then((res) => {
        if (!cancelled) setPlatformOutputs(res.items ?? [])
      })
      .catch(() => {
        if (!cancelled) setPlatformOutputs([])
      })
    return () => {
      cancelled = true
    }
  }, [enabled, runId, tab, taskId])

  if (loading && !state.session) {
    return (
      <div
        className={cn(
          'flex items-center justify-center gap-2 rounded-lg border bg-muted/20 py-8 text-xs text-muted-foreground',
          className
        )}
        data-testid='agent-session-loading'
      >
        <Spinner className='size-4' />
        正在加载 Agent 会话…
      </div>
    )
  }

  if (error && !state.session) {
    return (
      <Alert className={className} variant='destructive'>
        <AlertDescription className='flex items-center justify-between gap-2 text-xs'>
          <span>加载 Agent 会话失败：{error}</span>
          <Button onClick={reload} size='sm' type='button' variant='outline'>
            <RefreshCw className='size-3' />
            重试
          </Button>
        </AlertDescription>
      </Alert>
    )
  }

  const session = state.session
  if (!session) return null

  const activeTurn =
    session.turns.find((t) => t.taskId === session.activeTaskId) ??
    session.turns[session.turns.length - 1]
  const activeOverlay = activeTurn
    ? state.liveByTaskId[activeTurn.taskId]
    : undefined
  const activeArtifacts = activeTurn
    ? extractTurnArtifacts(activeTurn.outputData)
    : null
  const activeTotalTokens = activeTurn?.usage?.run?.totalTokens

  return (
    <div
      className={cn(
        '@container flex flex-col overflow-hidden rounded-lg border bg-card',
        className
      )}
      data-testid='agent-session-inspector'
    >
      {/* 统一会话头部 */}
      <div className='flex flex-wrap items-center justify-between gap-2 border-b bg-muted/25 px-3 py-2'>
        <div className='flex min-w-0 flex-wrap items-center gap-2'>
          <span className='inline-flex items-center gap-1.5 text-xs font-medium'>
            <Bot className='text-primary size-3.5 shrink-0' />
            <span className='truncate font-mono'>
              {session.agentCode || 'Agent'}
            </span>
          </span>
          {session.conversationId && (
            <Badge
              className='px-1.5 py-0 font-mono text-[10px]'
              variant='secondary'
            >
              Session #{session.conversationId.slice(0, 6)}
            </Badge>
          )}
          <span className='text-muted-foreground text-[11px] tabular-nums'>
            共 {session.turns.length} 轮
          </span>
          {activeTotalTokens && (
            <span className='hidden text-[11px] text-muted-foreground tabular-nums @md:inline'>
              · {activeTotalTokens} tokens
            </span>
          )}
        </div>
        <div className='flex items-center gap-1.5'>
          {streaming && (
            <Badge className='gap-1 px-1.5 py-0 text-[10px]' variant='outline'>
              <Loader2 className='size-2.5 animate-spin' />
              实时
            </Badge>
          )}
          {headerExtra}
        </div>
      </div>

      <Tabs
        className='flex flex-col'
        onValueChange={(v) => setTab(v as typeof tab)}
        value={tab}
      >
        <div className='border-b px-3 py-1.5'>
          <TabsList className='h-7'>
            <TabsTrigger className='px-2.5 text-xs' value='session'>
              会话
            </TabsTrigger>
            <TabsTrigger className='px-2.5 text-xs' value='input'>
              输入
            </TabsTrigger>
            <TabsTrigger className='px-2.5 text-xs' value='output'>
              输出
            </TabsTrigger>
            <TabsTrigger className='px-2.5 text-xs' value='artifacts'>
              产物
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent className='m-0' value='session'>
          <MessageScrollerProvider>
            <MessageScroller className='h-[340px] @lg:h-[420px]'>
              <MessageScrollerViewport>
                <MessageScrollerContent className='gap-5 p-3 @md:p-4'>
                  {session.turns.map((turn) => {
                    const overlay = state.liveByTaskId[turn.taskId]
                    const effectiveStatus = overlay?.status ?? turn.status
                    const running = isTurnRunningStatus(effectiveStatus)
                    const tools = mergeTurnTools(turn.toolTraces, overlay)
                    const displayAnswer = resolveTurnDisplayAnswer(turn, overlay)
                    const turnError = overlay?.error ?? turn.error
                    const isFocusedTurn = turn.taskId === session.activeTaskId

                    return (
                      <MessageScrollerItem
                        className={cn(
                          'flex flex-col gap-3 rounded-lg transition-colors',
                          isFocusedTurn &&
                            session.turns.length > 1 &&
                            'bg-muted/20 p-2.5 ring-1 ring-border/70'
                        )}
                        data-testid={`session-turn-${turn.turnIndex}`}
                        key={turn.taskId}
                        scrollAnchor={isFocusedTurn}
                      >
                        <motion.div
                          animate={{ opacity: 1, y: 0 }}
                          className='flex flex-col gap-3'
                          initial={{ opacity: 0, y: 6 }}
                          transition={{ duration: 0.2, ease: EASE_SMOOTH }}
                        >
                        <div className='flex items-center justify-between gap-2 text-[11px] text-muted-foreground tabular-nums'>
                          <span className='font-medium'>
                            第 {turn.turnIndex} 轮 · {turn.sourceLabel}
                          </span>
                          {turn.startedAt && (
                            <span>{formatDateTime(turn.startedAt)}</span>
                          )}
                        </div>

                        {turn.inputMessage && (
                          <Message align='end'>
                            <MessageContent>
                              <Bubble
                                align='end'
                                className='max-w-full @md:max-w-[85%]'
                                variant='secondary'
                              >
                                <BubbleContent className='text-xs leading-relaxed whitespace-pre-wrap @md:text-sm'>
                                  {turn.inputMessage}
                                </BubbleContent>
                              </Bubble>
                            </MessageContent>
                          </Message>
                        )}

                        <Message align='start'>
                          <MessageContent>
                            <MessageHeader className='px-0 text-[11px]'>
                              {session.agentCode || 'Agent'}
                            </MessageHeader>

                            <TurnExecutionTrace
                              running={running}
                              tools={tools}
                              turn={turn}
                            />

                            {displayAnswer ? (
                              <Bubble
                                align='start'
                                className='max-w-full @md:max-w-[92%]'
                                variant='muted'
                              >
                                <BubbleContent className='space-y-2 text-xs leading-relaxed @md:text-sm'>
                                  <ReactMarkdown remarkPlugins={[remarkGfm]}>
                                    {displayAnswer}
                                  </ReactMarkdown>
                                </BubbleContent>
                              </Bubble>
                            ) : running ? (
                              <Bubble align='start' variant='muted'>
                                <BubbleContent className='flex items-center gap-2 text-xs text-muted-foreground'>
                                  <Loader2 className='size-3.5 animate-spin' />
                                  <ShimmerText>正在生成回复…</ShimmerText>
                                </BubbleContent>
                              </Bubble>
                            ) : null}

                            {turnError && (
                              <Bubble
                                align='start'
                                className='max-w-full'
                                variant='destructive'
                              >
                                <BubbleContent className='text-xs'>
                                  {turnError}
                                </BubbleContent>
                              </Bubble>
                            )}
                          </MessageContent>
                        </Message>
                        </motion.div>
                      </MessageScrollerItem>
                    )
                  })}
                </MessageScrollerContent>
              </MessageScrollerViewport>
              <MessageScrollerButton />
            </MessageScroller>
          </MessageScrollerProvider>

          <div className='flex items-center justify-between gap-2 border-t bg-muted/15 px-3 py-1.5 text-[11px] text-muted-foreground'>
            <span className='inline-flex items-center gap-1'>
              <Lock className='size-3' />
              只读执行会话 · 由工作流自动驱动
            </span>
            {activeOverlay?.interactionRequired && (
              <span className='text-amber-600 dark:text-amber-400'>
                等待交互确认
              </span>
            )}
          </div>
        </TabsContent>

        <TabsContent className='m-0 p-3' value='input'>
          <AgentTurnInput data={activeTurn?.inputData} labels={fieldLabels} />
        </TabsContent>

        <TabsContent className='m-0 p-3' value='output'>
          <RichResultView
            compact
            data={activeTurn?.outputData}
            emptyText='暂无输出数据'
            labels={fieldLabels}
          />
        </TabsContent>

        <TabsContent className='m-0 space-y-3 p-3' value='artifacts'>
          {platformOutputs.length > 0 && (
            <div className='space-y-2' data-testid='platform-outputs-list'>
              <p className='text-xs font-medium text-muted-foreground'>
                平台产物文件
              </p>
              <div className='divide-y rounded-md border'>
                {platformOutputs.map((item) => (
                  <div
                    key={item.outputId}
                    className='flex items-center justify-between gap-2 px-3 py-2 text-xs'
                  >
                    <div className='flex min-w-0 items-center gap-2'>
                      <FileText className='size-3.5 shrink-0 text-muted-foreground' />
                      <div className='min-w-0'>
                        <p className='truncate font-medium'>{item.name}</p>
                        {(item.mimeType || item.sizeBytes !== undefined) && (
                          <p className='truncate text-[11px] text-muted-foreground'>
                            {[
                              item.mimeType,
                              item.sizeBytes !== undefined
                                ? `${Math.max(1, Math.round(item.sizeBytes / 1024))} KB`
                                : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        )}
                      </div>
                    </div>
                    <Button asChild size='sm' variant='outline'>
                      <a
                        href={`/api/runs/${encodeURIComponent(runId)}/tasks/${encodeURIComponent(taskId)}/outputs/${encodeURIComponent(item.outputId)}/download`}
                        rel='noreferrer'
                        target='_blank'
                      >
                        <Download className='size-3.5' />
                        下载
                      </a>
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}
          <RichResultView
            compact
            data={activeArtifacts}
            emptyText={
              platformOutputs.length > 0
                ? ''
                : '本次执行未生成文件或链接产物'
            }
            labels={fieldLabels}
          />
        </TabsContent>
      </Tabs>

      {footerSlot && (
        <div className='border-t bg-muted/15 px-3 py-2'>{footerSlot}</div>
      )}
    </div>
  )
}

function mergeTurnTools(
  historical: AgentToolTraceItem[] | undefined,
  overlay: { toolOrder: string[]; toolsById: Record<string, AgentToolTraceItem> } | undefined
): AgentToolTraceItem[] {
  const order: string[] = []
  const byId = new Map<string, AgentToolTraceItem>()
  for (const item of historical ?? []) {
    if (!item.toolCallId) continue
    order.push(item.toolCallId)
    byId.set(item.toolCallId, item)
  }
  if (overlay) {
    for (const id of overlay.toolOrder) {
      const liveItem = overlay.toolsById[id]
      if (!liveItem) continue
      if (!byId.has(id)) {
        order.push(id)
      }
      byId.set(id, { ...byId.get(id), ...liveItem })
    }
  }
  return order.map((id) => byId.get(id)!).filter(Boolean)
}

function inputRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function AgentTurnInput({ data, labels }: {
  data?: Record<string, unknown>
  labels?: Record<string, string>
}) {
  const fullInput = <RichResultView compact data={data} emptyText='无输入数据' labels={labels} />
  if (typeof data?.instruction !== 'string') return fullInput
  const hint = agentInputSizeHint(data.instruction, data.upstreamHandoff, data.inputs)
  const handoff = Object.entries(inputRecord(data.upstreamHandoff) ?? {})
  const inputs = inputRecord(data.inputs)
  return (
    <div className='space-y-3 text-xs [overflow-wrap:anywhere]' data-testid='agent-actual-input'>
      <p className='font-medium'>本次节点输入</p>
      {hint && <p className='text-amber-700 dark:text-amber-400'>{hint}</p>}
      <p className='whitespace-pre-wrap'>{data.instruction}</p>
      {handoff.map(([id, value]) => {
        const source = inputRecord(value)
        return <div key={id} className='space-y-1'>
          <p className='font-medium'>自动接收 · {typeof source?.label === 'string' ? source.label : id}</p>
          <RichResultView compact data={inputRecord(source?.output)} labels={labels} emptyText='无输出数据' />
        </div>
      })}
      {Object.keys(inputs ?? {}).length > 0 && (
        <div className='space-y-1'>
          <p className='font-medium'>指定输入</p>
          <RichResultView compact data={inputs} labels={labels} />
        </div>
      )}
      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button size='sm' variant='outline' type='button'>完整任务参数</Button>
        </CollapsibleTrigger>
        <CollapsibleContent className='pt-2'>{fullInput}</CollapsibleContent>
      </Collapsible>
    </div>
  )
}
