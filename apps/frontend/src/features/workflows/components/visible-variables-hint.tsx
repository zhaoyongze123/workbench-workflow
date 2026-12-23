import type { VisibleVariable } from '@workbench-workflow/contracts'
import { Label } from '@/components/ui/label'
import { useVisibleVariables } from '../store/workflow-editor-store'

function describeVisibleVariable(variable: VisibleVariable): string {
  if (variable.source === 'workflowInput') {
    return `工作流输入.${variable.path.join('.')}`
  }
  if (variable.source === 'loopItem') {
    return `${variable.nodeLabel}.当前元素`
  }
  if (variable.source === 'loopIndex') {
    return `${variable.nodeLabel}.轮次`
  }
  return `${variable.nodeLabel}.${variable.path.join('.')}`
}

/** 当前节点可见变量（来自 contracts 的控制结构数据流分析，而非简单图可达性） */
export function VisibleVariablesHint({ nodeId }: { nodeId: string }) {
  const variables = useVisibleVariables(nodeId)
  return (
    <div className='flex flex-col gap-2'>
      <Label>当前节点可见变量</Label>
      {variables.length === 0 ? (
        <p className='text-muted-foreground text-xs'>
          暂无可引用变量（上游节点需显式声明输出约定）
        </p>
      ) : (
        <ul
          className='bg-muted/40 max-h-40 space-y-1 overflow-auto rounded-md border p-2 font-mono text-xs'
          data-testid='visible-variables'
        >
          {variables.map((variable) => (
            <li key={variable.token}>
              <code>{variable.token}</code>
              <span className='text-muted-foreground ml-2 font-sans'>
                {describeVisibleVariable(variable)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
