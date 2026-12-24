import { Badge } from '@/components/ui/badge'
import { useVisibleVariables } from '../store/workflow-editor-store'
import {
  formatVariableLabel,
  formatVariableType,
  groupVisibleVariables,
} from './variable-picker'

/** 当前节点可见变量（来自 contracts 的控制结构数据流分析） */
export function VisibleVariablesHint({ nodeId }: { nodeId: string }) {
  const variables = useVisibleVariables(nodeId)
  const groups = groupVisibleVariables(variables)

  if (variables.length === 0) {
    return (
      <p className='text-muted-foreground text-xs' data-testid='visible-variables'>
        暂无可用上游变量
      </p>
    )
  }

  return (
    <div
      className='flex max-h-48 flex-col gap-3 overflow-auto text-xs'
      data-testid='visible-variables'
    >
      {groups.map((group) => (
        <div className='flex flex-col gap-1.5' key={group.key}>
          <div className='text-muted-foreground text-[11px] font-medium'>
            {group.label}
          </div>
          <ul className='flex flex-col gap-1'>
            {group.variables.map((variable) => (
              <li
                className='flex items-center justify-between gap-2'
                key={`${variable.source}:${variable.token}`}
              >
                <span className='min-w-0 truncate font-mono text-[11px]'>
                  {formatVariableLabel(variable)}
                </span>
                <Badge
                  className='shrink-0 px-1.5 py-0 text-[10px] font-normal'
                  variant='secondary'
                >
                  {formatVariableType(variable)}
                </Badge>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}
