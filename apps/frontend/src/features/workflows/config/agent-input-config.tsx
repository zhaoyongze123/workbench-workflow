import { useMemo } from 'react'
import type { JsonValue } from '@workbench-workflow/contracts'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Switch } from '@/components/ui/switch'
import { InfoTooltip } from '@/components/info-tooltip'
import { agentInputSizeHint } from '@/features/agent-session/agent-input-size'
import { formatVariableLabel } from '../components/variable-picker'
import { previewAgentInput } from '../lib/agent-input-preview'
import { useWorkflowEditorStore } from '../store/workflow-editor-store'
import { AgentInputsEditor } from './agent-inputs-editor'

export function formatAgentInputSummary(
  hasHandoff: boolean,
  inputCount: number,
  instructionRefs = 0
): string {
  const sources = [
    hasHandoff && '上游任务成果',
    inputCount > 0 && `${inputCount} 个指定输入`,
    instructionRefs > 0 && `${instructionRefs} 处指令引用`,
  ].filter(Boolean)
  return `当前输入：${sources.join(' + ') || '无额外输入'}`
}

export function AgentInputConfigSection({
  nodeId,
  inheritUpstream,
  inputs,
  onInheritUpstreamChange,
  onInputsChange,
}: {
  nodeId: string
  inheritUpstream: boolean
  inputs: Record<string, JsonValue>
  onInheritUpstreamChange: (checked: boolean) => void
  onInputsChange: (inputs: Record<string, JsonValue>) => void
}) {
  const inputCount = Object.keys(inputs).length
  const { canvas, business, pinnedSamples, visibleVariables } =
    useWorkflowEditorStore()
  const preview = useMemo(
    () =>
      previewAgentInput(
        { canvas, business },
        nodeId,
        pinnedSamples,
        new Map(
          (visibleVariables[nodeId] ?? []).map((field) => [
            field.token,
            formatVariableLabel(field),
          ])
        )
      ),
    [canvas, business, nodeId, pinnedSamples, visibleVariables]
  )
  const sizeHint = agentInputSizeHint(
    preview.instruction,
    preview.handoff,
    preview.inputs
  )

  return (
    <div
      className='flex flex-col gap-3 rounded-md border bg-muted/20 p-3'
      data-testid='agent-input-config'
    >
      <div className='flex items-center justify-between'>
        <span className='text-xs font-medium'>输入配置</span>
        <span
          className='max-w-[72%] text-right text-[11px] text-muted-foreground'
          data-testid='agent-input-summary'
        >
          {formatAgentInputSummary(
            preview.handoff.length > 0,
            inputCount,
            preview.instructionRefs
          )}
        </span>
      </div>

      <div className='flex items-center justify-between gap-3'>
        <div className='flex items-center gap-1'>
          <Label
            className='text-xs font-medium'
            htmlFor='agent-inherit-upstream'
          >
            自动接收上游成果
          </Label>
          <InfoTooltip content='只接收直接相连的智能体、人工、多智能体调度或汇聚节点的输出。不会传递完整对话，文件访问仍需授权。' />
        </div>
        <Switch
          checked={inheritUpstream}
          data-testid='agent-inherit-upstream-switch'
          id='agent-inherit-upstream'
          onCheckedChange={onInheritUpstreamChange}
        />
      </div>

      {inheritUpstream && !preview.handoff.length && (
        <p className='text-xs text-muted-foreground'>
          没有可自动接收的直接上游成果。需要启动参数或其他字段时，请用 @ 引用。
        </p>
      )}
      <Separator />

      <AgentInputsEditor
        inputs={inputs}
        onChange={onInputsChange}
        title='指定输入'
      />
      {sizeHint && (
        <p className='text-xs text-amber-700 dark:text-amber-400' role='status'>
          按当前配置和固定样本估算，{sizeHint}
        </p>
      )}
      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button
            type='button'
            variant='ghost'
            size='sm'
            className='w-full justify-between'
            data-testid='agent-input-preview-trigger'
          >
            预览本节点接收内容
            <ChevronDown data-icon='inline-end' />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent
          className='space-y-2 pt-2 text-xs leading-relaxed [overflow-wrap:anywhere]'
          data-testid='agent-input-preview'
        >
          <p className='text-muted-foreground'>
            根据草稿和固定样本预览。实际值请在运行详情的「输入」中查看。
          </p>
          <PreviewRow
            label='任务指令'
            value={preview.instruction || '待填写'}
          />
          {preview.references.length > 0 && (
            <p className='text-muted-foreground'>
              引用了 {preview.references.join('、')}
            </p>
          )}
          {preview.handoff.map(({ id, label, output }) => (
            <PreviewRow key={id} label={`自动接收 · ${label}`} value={output} />
          ))}
          {Object.entries(preview.inputs).map(([key, value]) => (
            <PreviewRow key={key} label={`指定输入 · ${key}`} value={value} />
          ))}
          {preview.overlap && (
            <p className='text-amber-700 dark:text-amber-400'>
              已同时引用并自动接收同一来源。只需要部分字段时，关闭自动接收即可。
            </p>
          )}
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}

function PreviewRow({ label, value }: { label: string; value: unknown }) {
  return (
    <div>
      <p className='font-medium'>{label}</p>
      <p className='max-h-40 overflow-auto whitespace-pre-wrap text-muted-foreground'>
        {typeof value === 'string' ? value : JSON.stringify(value, null, 2)}
      </p>
    </div>
  )
}
