import { useState } from 'react'
import { Check, ChevronLeft, ChevronRight, CircleHelp } from 'lucide-react'
import type {
  EditorCanvasDocument,
  WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

const GUIDE_STEPS: Array<{
  title: string
  detail: string
  target?: 'start' | 'agent' | 'end'
}> = [
  {
    title: '开始输入',
    detail: '选中「开始」节点，定义运行时需要用户提供的字段。后续步骤可用 @ 引用这些输入。',
    target: 'start',
  },
  {
    title: '添加智能体',
    detail: '从左侧节点库添加 Agent，或在画布上连线后用「+」插入；再选择实际可用的智能体。',
    target: 'agent',
  },
  {
    title: '写任务指令',
    detail: '选中 Agent，在右侧写清目标、约束和交付格式；需要上游数据时用 @ 插入引用。',
    target: 'agent',
  },
  {
    title: '配置最终输出',
    detail: '选中「结束」节点，把上游结果映射为用户需要的最终字段。',
    target: 'end',
  },
  {
    title: '试跑并发布',
    detail: '点击工具栏「测试」检查草稿的真实结果；确认后发布，正式运行固定使用已发布版本。',
  },
] as const

const SEEN_KEY = 'workbench-workflow:editor-guide-seen:v1'

export function isBlankWorkflowDraft(
  canvas: EditorCanvasDocument,
  business: WorkbenchBusinessConfig
): boolean {
  const expectedKinds = ['start', 'agent', 'agent', 'end']
  if (
    canvas.nodes.length !== expectedKinds.length ||
    canvas.nodes.some((node, index) => node.kind !== expectedKinds[index]) ||
    canvas.edges.length !== 3
  ) {
    return false
  }

  return canvas.nodes
    .filter((node) => node.kind === 'agent')
    .every((node) => {
      const config = business.nodes[node.id]
      return (
        config?.kind === 'agent' &&
        !config.agentCode &&
        !config.instruction.trim() &&
        Object.keys(config.inputs ?? {}).length === 0 &&
        (config.outputSchema?.length ?? 0) === 0
      )
    })
}

export function shouldShowFirstWorkflowGuide(
  canvas: EditorCanvasDocument,
  business: WorkbenchBusinessConfig
): boolean {
  if (
    typeof window === 'undefined' ||
    !isBlankWorkflowDraft(canvas, business)
  ) {
    return false
  }
  try {
    return window.localStorage.getItem(SEEN_KEY) !== '1'
  } catch {
    return true
  }
}

export function markWorkflowGuideSeen(): void {
  try {
    window.localStorage.setItem(SEEN_KEY, '1')
  } catch {
    // 浏览器禁用本地存储时仍允许本次关闭引导。
  }
}

export function WorkflowGuideContent({
  step,
  onStepChange,
  onFocusTarget,
  onComplete,
}: {
  step: number
  onStepChange: (step: number) => void
  onFocusTarget: (target: NonNullable<(typeof GUIDE_STEPS)[number]['target']>) => void
  onComplete: () => void
}) {
  const current = GUIDE_STEPS[step]
  const target = current.target
  return (
    <div className='flex flex-col gap-3'>
      <div className='flex items-center justify-between gap-3'>
        <div className='flex items-center gap-2 text-xs font-medium text-muted-foreground'>
          <CircleHelp className='size-4' />
          <span>快速上手</span>
        </div>
        <span className='text-xs tabular-nums text-muted-foreground'>
          {step + 1} / {GUIDE_STEPS.length}
        </span>
      </div>
      <div className='flex gap-1' aria-label='引导进度'>
        {GUIDE_STEPS.map((item, index) => (
          <span
            aria-hidden='true'
            className={cn(
              'h-1 flex-1 rounded-full',
              index <= step ? 'bg-primary' : 'bg-muted'
            )}
            key={item.title}
          />
        ))}
      </div>
      <div>
        <h2 className='text-sm font-semibold'>{current.title}</h2>
        <p className='mt-1 text-xs leading-relaxed text-muted-foreground'>{current.detail}</p>
      </div>
      {target && (
        <Button
          onClick={() => onFocusTarget(target)}
          size='sm'
          type='button'
          variant='outline'
        >
          定位到相关节点
        </Button>
      )}
      <div className='flex items-center justify-between border-t pt-2'>
        <Button
          disabled={step === 0}
          onClick={() => onStepChange(step - 1)}
          size='sm'
          type='button'
          variant='ghost'
        >
          <ChevronLeft data-icon='inline-start' />上一步
        </Button>
        {step < GUIDE_STEPS.length - 1 ? (
          <Button
            onClick={() => onStepChange(step + 1)}
            size='sm'
            type='button'
          >
            下一步<ChevronRight data-icon='inline-end' />
          </Button>
        ) : (
          <Button onClick={onComplete} size='sm' type='button'>
            <Check data-icon='inline-start' />完成引导
          </Button>
        )}
      </div>
      <p className='text-[11px] leading-relaxed text-muted-foreground'>列表导入工作流时，也可以先选一个示例，再按自己的场景调整。</p>
    </div>
  )
}

export function WorkflowEditorGuide({
  open,
  onClose,
  onFocusTarget,
}: {
  open: boolean
  onClose: () => void
  onFocusTarget: (target: NonNullable<(typeof GUIDE_STEPS)[number]['target']>) => void
}) {
  const [step, setStep] = useState(0)
  if (!open) return null
  return (
    <aside
      aria-label='工作流快速上手引导'
      className='absolute bottom-4 right-4 z-10 w-[min(21rem,calc(100%-5rem))] rounded-lg border bg-background/95 p-4 shadow-lg backdrop-blur-sm'
      data-testid='workflow-editor-guide'
    >
      <div className='absolute right-2 top-2'>
        <Button
          className='h-7 px-2 text-xs'
          onClick={() => {
            markWorkflowGuideSeen()
            onClose()
          }}
          type='button'
          variant='ghost'
        >
          跳过
        </Button>
      </div>
      <WorkflowGuideContent
        onComplete={() => {
          markWorkflowGuideSeen()
          onClose()
        }}
        onFocusTarget={(target) => {
          onFocusTarget(target)
          onClose()
        }}
        onStepChange={setStep}
        step={step}
      />
      <p className='mt-1 text-center text-[11px] text-muted-foreground'>可随时从工具栏「操作帮助」重新打开</p>
    </aside>
  )
}
