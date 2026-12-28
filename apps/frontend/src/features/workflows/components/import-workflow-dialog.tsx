import { useRef, useState, type ChangeEvent, type DragEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  MAX_WORKFLOW_IMPORT_BYTES,
  workflowExportDocumentSchema,
  type WorkflowExportDocument,
} from '@workbench-workflow/contracts'
import { ChevronDown, Download, FileJson, Upload, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { InfoTooltip } from '@/components/info-tooltip'
import { invalidateWorkflowData } from '@/features/operations/queries'
import * as api from '../api/workflows-api'
import { WORKFLOW_EXAMPLES } from '../examples'
import { downloadWorkflowJson } from '../lib/download-workflow-json'

interface ImportWorkflowDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

interface ParsedFileState {
  fileName: string
  document: WorkflowExportDocument
}

/**
 * 工作流定义 JSON 导入弹窗：
 * - 上传并校验工作流 JSON 文件（体积上限 2 MB，严格 Schema 校验）
 * - 始终创建独立新工作流，不覆盖已有工作流
 * - 导入成功后默认停用触发器并直接进入编辑器
 */
export function ImportWorkflowDialog({
  open,
  onOpenChange,
}: ImportWorkflowDialogProps) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [parsedFile, setParsedFile] = useState<ParsedFileState | null>(null)
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [importing, setImporting] = useState(false)
  const [examplesOpen, setExamplesOpen] = useState(false)

  const reset = () => {
    setParsedFile(null)
    setName('')
    setError(null)
    setIsDragging(false)
    setExamplesOpen(false)
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && !importing) {
      reset()
    }
    onOpenChange(nextOpen)
  }

  const processFile = async (file: File) => {
    setError(null)
    if (file.size > MAX_WORKFLOW_IMPORT_BYTES) {
      setParsedFile(null)
      setError('文件体积超过 2 MB 上限，请确认选择的是工作流定义文件。')
      return
    }
    try {
      const text = await file.text()
      const raw = JSON.parse(text) as unknown
      const checked = workflowExportDocumentSchema.safeParse(raw)
      if (!checked.success) {
        const field = checked.error.issues[0]?.path[0]
        setParsedFile(null)
        setError(
          field === 'schemaVersion' || field === 'format'
            ? '无法识别工作流文件版本。请从工作流列表重新导出 JSON，或从下方选择示例。'
            : '工作流定义不完整。请检查节点、连线和触发器配置，或重新导出后再导入。'
        )
        return
      }
      setExamplesOpen(false)
      setParsedFile({ fileName: file.name, document: checked.data })
      setName(checked.data.workflow.name)
    } catch {
      setParsedFile(null)
      setError('无法解析文件内容，请上传有效的 JSON 文件。')
    }
  }

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (file) {
      event.target.value = ''
      void processFile(file)
    }
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setIsDragging(false)
    const file = event.dataTransfer.files?.[0]
    if (file) {
      void processFile(file)
    }
  }

  const handleImport = async () => {
    if (!parsedFile) {
      setError('请先选择工作流 JSON 文件')
      return
    }
    const trimmedName = name.trim()
    if (!trimmedName) {
      setError('工作流名称不能为空')
      return
    }
    setError(null)
    setImporting(true)
    try {
      const result = await api.importWorkflowDefinition({
        name: trimmedName,
        definition: parsedFile.document,
      })
      queryClient.setQueryData(
        api.workflowImportWarningsKey(result.workflow.id),
        result.warnings
      )
      await invalidateWorkflowData(queryClient)
      toast.success(`已导入工作流「${result.workflow.name}」`)
      reset()
      onOpenChange(false)
      await navigate({
        to: '/workflows/$workflowId',
        params: { workflowId: result.workflow.id },
      })
    } catch (err) {
      const message =
        err instanceof api.ApiError
          ? err.issues.length > 0
            ? `${err.message}：${err.issues.join('；')}`
            : err.message
          : err instanceof Error
            ? err.message
            : String(err)
      setError(message)
    } finally {
      setImporting(false)
    }
  }

  const nodeCount = parsedFile?.document.workflow.canvas.nodes.length ?? 0
  const triggerCount = parsedFile?.document.triggers.length ?? 0

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent
        className='max-h-[90dvh] overflow-y-auto sm:max-w-md'
        data-testid='import-workflow-dialog'
      >
        <DialogHeader>
          <DialogTitle className='flex items-center gap-1.5'>
            <span>导入工作流</span>
            <InfoTooltip content='上传工作流 JSON 定义文件，将创建独立的新工作流草稿。' />
          </DialogTitle>
        </DialogHeader>

        <FieldGroup className='gap-4'>
          <input
            accept='.json,application/json'
            className='sr-only'
            data-testid='import-workflow-file-input'
            onChange={handleFileChange}
            ref={fileInputRef}
            type='file'
          />

          {!parsedFile ? (
            <div
              className={
                isDragging
                  ? 'flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-foreground/50 bg-muted/40 px-4 py-8 text-center transition-colors'
                  : 'flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center transition-colors hover:border-foreground/30 hover:bg-muted/20'
              }
              onClick={() => fileInputRef.current?.click()}
              onDragLeave={() => setIsDragging(false)}
              onDragOver={(event) => {
                event.preventDefault()
                setIsDragging(true)
              }}
              onDrop={handleDrop}
              role='button'
              tabIndex={0}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  fileInputRef.current?.click()
                }
              }}
            >
              <Upload className='size-5 text-muted-foreground' />
              <div className='text-sm font-medium'>
                点击选择或拖入 JSON 文件
              </div>
              <p className='text-xs text-muted-foreground'>
                支持导出的草稿或已发布工作流定义，最大 2 MB
              </p>
            </div>
          ) : (
            <div className='flex items-start justify-between gap-3 rounded-lg border bg-muted/25 px-3 py-2.5'>
              <div className='flex min-w-0 items-start gap-2.5'>
                <FileJson className='mt-0.5 size-4 shrink-0 text-muted-foreground' />
                <div className='min-w-0'>
                  <div className='truncate text-sm font-medium'>
                    {parsedFile.fileName}
                  </div>
                  <div className='mt-0.5 text-xs text-muted-foreground tabular-nums'>
                    {nodeCount} 个节点
                    {triggerCount > 0
                      ? ` · ${triggerCount} 个触发器（导入后默认停用）`
                      : ''}
                  </div>
                </div>
              </div>
              <Button
                aria-label='重新选择文件'
                disabled={importing}
                onClick={reset}
                size='icon-sm'
                type='button'
                variant='ghost'
              >
                <X className='size-3.5' />
              </Button>
            </div>
          )}

          {parsedFile && (
            <Field className='gap-1.5'>
              <FieldLabel
                className='flex items-center gap-1.5'
                htmlFor='import-workflow-name'
              >
                <span>工作流名称</span>
                <InfoTooltip content='导入将生成独立工作流，不会覆盖任何已有流程。' />
              </FieldLabel>
              <Input
                data-testid='import-workflow-name-input'
                disabled={importing}
                id='import-workflow-name'
                maxLength={200}
                onChange={(event) => setName(event.target.value)}
                placeholder='输入新工作流名称'
                value={name}
              />
            </Field>
          )}

          {error && (
            <FieldError data-testid='import-workflow-error'>{error}</FieldError>
          )}

          <Collapsible onOpenChange={setExamplesOpen} open={examplesOpen}>
            <CollapsibleTrigger asChild>
              <Button
                className='h-auto w-full justify-between px-0 py-1 text-sm font-medium'
                disabled={importing}
                type='button'
                variant='ghost'
              >
                <span>从示例选择</span>
                <ChevronDown
                  className={`size-4 text-muted-foreground transition-transform ${examplesOpen ? 'rotate-180' : ''}`}
                />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className='pt-1'>
              <div className='flex flex-col gap-1 rounded-md bg-muted/25 p-1.5'>
                {WORKFLOW_EXAMPLES.map((example) => (
                  <div
                    className='flex min-w-0 items-center gap-2 rounded-sm px-2 py-1.5 hover:bg-background'
                    key={example.id}
                  >
                    <Button
                      className='h-auto min-w-0 flex-1 flex-col items-start justify-start gap-0 px-0 py-0 text-left font-normal'
                      disabled={importing}
                      onClick={() => {
                        setError(null)
                        setExamplesOpen(false)
                        setParsedFile({
                          fileName: `${example.name}.json`,
                          document: example.document,
                        })
                        setName(example.name)
                      }}
                      type='button'
                      variant='ghost'
                    >
                      <span className='max-w-full truncate text-sm font-medium'>
                        {example.name}
                      </span>
                      <span className='text-xs whitespace-normal text-muted-foreground'>
                        {example.pattern} · {example.summary}
                      </span>
                    </Button>
                    <Button
                      aria-label={`下载${example.name}示例`}
                      disabled={importing}
                      onClick={() => downloadWorkflowJson(example.document)}
                      size='icon-sm'
                      type='button'
                      variant='ghost'
                    >
                      <Download />
                    </Button>
                  </div>
                ))}
              </div>
              <p className='px-1 pt-2 text-xs text-muted-foreground'>
                导入后请绑定自己的智能体。触发器默认停用。
              </p>
            </CollapsibleContent>
          </Collapsible>
        </FieldGroup>

        <DialogFooter>
          <Button
            disabled={importing}
            onClick={() => handleOpenChange(false)}
            type='button'
            variant='outline'
          >
            取消
          </Button>
          <Button
            data-testid='import-workflow-submit'
            disabled={!parsedFile || importing}
            onClick={() => void handleImport()}
            type='button'
          >
            {importing ? (
              <>
                <Spinner data-icon='inline-start' />
                导入中…
              </>
            ) : (
              '导入并编辑'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
