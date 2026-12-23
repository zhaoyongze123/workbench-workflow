import { Label } from '@/components/ui/label'
import { useVisibleVariables } from '../store/workflow-editor-store'
import {
  formatVariableLabel,
  formatVariableType,
  groupVisibleVariables,
} from './variable-picker'

/** 当前节点可见变量（来自 contracts 的控制结构数据流分析，而非简单图可达性） */
export function VisibleVariablesHint({ nodeId }: { nodeId: string }) {
  const variables = useVisibleVariables(nodeId)
  const groups = groupVisibleVariables(variables)
  return (
    <div className='flex flex-col gap-2'>
      <Label>当前节点可见变量</Label>
      <p className='text-muted-foreground text-xs'>
        在输入框右侧点击 {'{ }'} 按钮或输入 @ 即可插入变量
      </p>
      {variables.length === 0 ? (
        <p className='text-muted-foreground text-xs'>
          暂无可引用变量（上游节点需显式声明输出约定）
        </p>
      ) : (
        <div
          className='bg-muted/40 max-h-48 space-y-2 overflow-auto rounded-md border p-2 text-xs'
          data-testid='visible-variables'
        >
          {groups.map((group) => (
            <div key={group.key}>
              <div className='text-muted-foreground mb-1 text-[11px] font-medium'>
                {group.label}
              </div>
              <ul className='space-y-1'>
                {group.variables.map((variable) => (
                  <li
                    className='flex items-start justify-between gap-2'
                    key={`${variable.source}:${variable.token}`}
                  >
                    <div className='min-w-0'>
                      <span className='font-medium'>
                        {formatVariableLabel(variable)}
                      </span>
                      {variable.description ? (
                        <span className='text-muted-foreground ml-1.5'>
                          {variable.description}
                        </span>
                      ) : null}
                    </div>
                    <span className='bg-muted text-muted-foreground shrink-0 rounded px-1.5 py-0.5 text-[10px]'>
                      {formatVariableType(variable)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
