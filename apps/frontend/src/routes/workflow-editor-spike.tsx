/**
 * 工作流编辑器组件移植验证页（Spike，仅用于验证模板组件可复用性，不进入正式导航）。
 */
import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { SchemaBuilder } from '@/features/workflows/components/schema-builder'
import { TemplateBadgeInput } from '@/features/workflows/components/template-badge-input'
import {
  useSelectedNodeId,
  useWorkflowEditorStore,
  WorkflowEditorProvider,
} from '@/features/workflows/store/workflow-editor-store'
import type { EditorEdge, EditorNode } from '@/features/workflows/types'

const demoNodes: EditorNode[] = [
  {
    id: 'calc',
    data: {
      label: '计算 Agent',
      type: 'agent',
      outputSchema: [
        { id: 'f1', name: 'result', type: 'number', description: '计算结果' },
        { id: 'f2', name: 'passed', type: 'boolean' },
      ],
    },
  },
  {
    id: 'review',
    data: {
      label: '审核 Agent',
      type: 'agent',
      outputSchema: [
        { id: 'f3', name: 'passed', type: 'boolean', description: '审核结论' },
        { id: 'f4', name: 'feedback', type: 'string', description: '审核意见' },
      ],
    },
  },
]

const demoEdges: EditorEdge[] = [{ id: 'e1', source: 'calc', target: 'review' }]

export const Route = createFileRoute('/workflow-editor-spike')({
  component: WorkflowEditorSpikePage,
})

function WorkflowEditorSpikePage() {
  return (
    <WorkflowEditorProvider initialEdges={demoEdges} initialNodes={demoNodes}>
      <WorkflowEditorSpikeContent />
    </WorkflowEditorProvider>
  )
}

function WorkflowEditorSpikeContent() {
  const { nodes, selectNode, updateNodeOutputSchema } =
    useWorkflowEditorStore()
  const selectedNodeId = useSelectedNodeId()
  const selectedNode = nodes.find((node) => node.id === selectedNodeId)
  const [instruction, setInstruction] = useState('')

  return (
    <div className='mx-auto flex max-w-5xl flex-col gap-6 p-6'>
      <div>
        <h1 className='text-2xl font-bold'>工作流编辑器组件移植验证</h1>
        <p className='text-muted-foreground mt-1 text-sm'>
          SchemaBuilder 与 TemplateBadgeInput 已从 Vercel Workflow Builder
          模板移植，使用本地 WorkflowEditor 上下文替代 Jotai 与模板插件注册表。
        </p>
      </div>

      <div className='flex gap-2'>
        {nodes.map((node) => (
          <Button
            key={node.id}
            onClick={() => selectNode(node.id)}
            variant={node.id === selectedNodeId ? 'default' : 'outline'}
          >
            {node.data.label}
          </Button>
        ))}
      </div>

      {selectedNode && (
        <div className='grid gap-6 md:grid-cols-2'>
          <Card>
            <CardHeader>
              <CardTitle>任务指令（{selectedNode.data.label}）</CardTitle>
              <CardDescription>
                输入 @ 引用上游节点输出；审核 Agent 仅能看到 计算 Agent 的字段
              </CardDescription>
            </CardHeader>
            <CardContent className='flex flex-col gap-4'>
              <div className='flex flex-col gap-2'>
                <Label htmlFor='spike-instruction'>指令内容</Label>
                <TemplateBadgeInput
                  id='spike-instruction'
                  onChange={setInstruction}
                  placeholder='例如：请审核以下计算结果 @'
                  value={instruction}
                />
              </div>
              <div className='flex flex-col gap-2'>
                <Label>原始值（DSL 变量引用）</Label>
                <pre className='bg-muted min-h-12 rounded-md p-3 font-mono text-xs break-all whitespace-pre-wrap'>
                  {instruction || '（空）'}
                </pre>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>输出约定（{selectedNode.data.label}）</CardTitle>
              <CardDescription>
                供后续节点、条件或循环引用的业务变量在此显式声明
              </CardDescription>
            </CardHeader>
            <CardContent>
              <SchemaBuilder
                onChange={(schema) =>
                  updateNodeOutputSchema(selectedNode.id, schema)
                }
                schema={selectedNode.data.outputSchema ?? []}
              />
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  )
}
