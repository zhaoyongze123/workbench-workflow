import type { JsonValue } from '@workbench-workflow/contracts'
import { InfoTooltip } from '@/components/info-tooltip'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Switch } from '@/components/ui/switch'
import { AgentInputsEditor } from './agent-inputs-editor'

export function formatAgentInputSummary(
  inheritUpstream: boolean,
  inputCount: number
): string {
  if (inheritUpstream && inputCount > 0) {
    return `当前输入：上游任务成果 + ${inputCount} 个指定输入`
  }
  if (inheritUpstream) {
    return '当前输入：上游任务成果'
  }
  if (inputCount > 0) {
    return `当前输入：${inputCount} 个指定输入`
  }
  return '当前输入：无额外输入'
}

export function AgentInputConfigSection({
  inheritUpstream,
  inputs,
  onInheritUpstreamChange,
  onInputsChange,
}: {
  inheritUpstream: boolean
  inputs: Record<string, JsonValue>
  onInheritUpstreamChange: (checked: boolean) => void
  onInputsChange: (inputs: Record<string, JsonValue>) => void
}) {
  const inputCount = Object.keys(inputs).length

  return (
    <div
      className='flex flex-col gap-3 rounded-md border bg-muted/20 p-3'
      data-testid='agent-input-config'
    >
      <div className='flex items-center justify-between'>
        <span className='text-xs font-medium'>输入配置</span>
        <span
          className='text-[11px] text-muted-foreground'
          data-testid='agent-input-summary'
        >
          {formatAgentInputSummary(inheritUpstream, inputCount)}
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
          <InfoTooltip content='接收直接上游节点的任务结论及共享产物。' />
        </div>
        <Switch
          checked={inheritUpstream}
          data-testid='agent-inherit-upstream-switch'
          id='agent-inherit-upstream'
          onCheckedChange={onInheritUpstreamChange}
        />
      </div>

      <Separator />

      <AgentInputsEditor
        inputs={inputs}
        onChange={onInputsChange}
        title='指定输入'
      />
    </div>
  )
}
