import { useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Code2, ExternalLink, Eye, FileText, Link2 } from 'lucide-react'
import {
  AnimatedCopyIcon,
  AnimatedIconTrigger,
} from '@/components/animate-icons'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { cn } from '@/lib/utils'

export interface ArtifactItem {
  name: string
  url: string
  size?: string
}

const KNOWN_FIELD_LABELS: Record<string, string> = {
  summary: '核心摘要',
  report: '分析报告',
  markdown: '报告正文',
  content: '正文内容',
  metrics: '指标明细',
  rows: '数据列表',
  items: '明细列表',
  artifacts: '关联文件与链接',
  files: '产物文件',
  links: '参考链接',
  result: '执行结果',
  topic: '主题',
  title: '标题',
}

export function isHttpUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https?:\/\/\S+$/i.test(value.trim())
}

export function isMarkdownText(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const text = value.trim()
  if (text.length < 16) return false
  return (
    /(^|\n)#{1,6}\s+\S/.test(text) ||
    /(^|\n)[-*+]\s+\S/.test(text) ||
    /(^|\n)>\s+\S/.test(text) ||
    /\*\*[^*]+\*\*/.test(text) ||
    /```[\s\S]*```/.test(text) ||
    /\|.+\|\s*\n\|[-:| ]+\|/.test(text)
  )
}

export function isArtifactList(value: unknown): value is ArtifactItem[] {
  if (!Array.isArray(value) || value.length === 0) return false
  return value.every(
    (item) =>
      item !== null &&
      typeof item === 'object' &&
      !Array.isArray(item) &&
      typeof (item as Record<string, unknown>).url === 'string' &&
      typeof (item as Record<string, unknown>).name === 'string'
  )
}

export function isTableRowsArray(
  value: unknown
): value is Array<Record<string, unknown>> {
  if (!Array.isArray(value) || value.length === 0) return false
  if (isArtifactList(value)) return false
  const first = value[0]
  if (first === null || typeof first !== 'object' || Array.isArray(first)) {
    return false
  }
  const firstKeys = Object.keys(first as Record<string, unknown>)
  if (firstKeys.length === 0 || firstKeys.length > 8) return false
  return value.every(
    (row) => row !== null && typeof row === 'object' && !Array.isArray(row)
  )
}

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (typeof value === 'number' || typeof value === 'string') return String(value)
  return JSON.stringify(value)
}

function MarkdownBlock({ content }: { content: string }) {
  const [copied, setCopied] = useState(false)

  const handleCopy = () => {
    void navigator.clipboard
      .writeText(content)
      .then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1800)
      })
      .catch(() => {})
  }

  return (
    <div
      className='bg-background group relative space-y-2.5 rounded-md border p-3.5 text-sm leading-relaxed'
      data-testid='rich-markdown-block'
    >
      <AnimatedIconTrigger asChild state={copied ? 'done' : 'idle'}>
        <Button
          aria-label='复制正文'
          className='absolute top-2 right-2 size-7 opacity-70 transition-opacity group-hover:opacity-100'
          onClick={handleCopy}
          size='icon'
          title={copied ? '已复制' : '复制正文'}
          type='button'
          variant='ghost'
        >
          <AnimatedCopyIcon className='size-3.5' />
        </Button>
      </AnimatedIconTrigger>
      <ReactMarkdown
        components={{
          h1: ({ children }) => (
            <h3 className='text-base font-semibold tracking-tight'>{children}</h3>
          ),
          h2: ({ children }) => (
            <h4 className='text-sm font-semibold tracking-tight'>{children}</h4>
          ),
          h3: ({ children }) => (
            <h5 className='text-xs font-semibold tracking-tight'>{children}</h5>
          ),
          p: ({ children }) => (
            <p className='text-foreground/90 text-xs leading-relaxed sm:text-sm'>
              {children}
            </p>
          ),
          ul: ({ children }) => (
            <ul className='list-disc space-y-1 pl-4 text-xs sm:text-sm'>
              {children}
            </ul>
          ),
          ol: ({ children }) => (
            <ol className='list-decimal space-y-1 pl-4 text-xs sm:text-sm'>
              {children}
            </ol>
          ),
          blockquote: ({ children }) => (
            <blockquote className='border-border text-muted-foreground border-l-2 pl-3 text-xs'>
              {children}
            </blockquote>
          ),
          code: ({ children }) => (
            <code className='bg-muted rounded px-1 py-0.5 font-mono text-[11px]'>
              {children}
            </code>
          ),
          a: ({ href, children }) => (
            <a
              className='text-primary inline-flex items-center gap-0.5 underline underline-offset-2'
              href={href}
              rel='noopener noreferrer'
              target='_blank'
            >
              {children}
              <ExternalLink className='size-3' />
            </a>
          ),
          table: ({ children }) => (
            <div className='overflow-x-auto rounded-md border'>
              <table className='w-full border-collapse text-xs'>
                {children}
              </table>
            </div>
          ),
          th: ({ children }) => (
            <th className='bg-muted/50 border-b px-2.5 py-1.5 text-left font-medium'>
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className='border-b px-2.5 py-1.5 tabular-nums'>{children}</td>
          ),
        }}
        remarkPlugins={[remarkGfm]}
      >
        {content}
      </ReactMarkdown>
    </div>
  )
}

function StructuredTableBlock({
  rows,
}: {
  rows: Array<Record<string, unknown>>
}) {
  const columns = Array.from(
    new Set(rows.flatMap((row) => Object.keys(row)))
  ).slice(0, 8)

  return (
    <div
      className='bg-background overflow-x-auto rounded-md border'
      data-testid='rich-table-block'
    >
      <Table>
        <TableHeader>
          <TableRow>
            {columns.map((column) => (
              <TableHead className='h-8 text-xs' key={column}>
                {column}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, rowIndex) => (
            <TableRow key={rowIndex}>
              {columns.map((column) => (
                <TableCell
                  className='py-2 text-xs tabular-nums'
                  key={column}
                >
                  {formatCellValue(row[column])}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

function ArtifactsBlock({ items }: { items: ArtifactItem[] }) {
  return (
    <div className='grid gap-2 sm:grid-cols-2' data-testid='rich-artifacts-block'>
      {items.map((item, index) => {
        const isFile = /\.[a-z0-9]{2,5}($|\?)/i.test(item.name)
        return (
          <a
            className='bg-background hover:border-primary/40 hover:bg-accent/40 flex items-center justify-between gap-2.5 rounded-md border px-3 py-2 text-xs transition-colors'
            href={item.url}
            key={`${item.url}-${index}`}
            rel='noopener noreferrer'
            target='_blank'
          >
            <div className='flex min-w-0 items-center gap-2'>
              {isFile ? (
                <FileText className='text-primary size-4 shrink-0' />
              ) : (
                <Link2 className='text-primary size-4 shrink-0' />
              )}
              <div className='min-w-0'>
                <div className='truncate font-medium'>{item.name}</div>
                {item.size && (
                  <div className='text-muted-foreground text-[10px] tabular-nums'>
                    {item.size}
                  </div>
                )}
              </div>
            </div>
            <ExternalLink className='text-muted-foreground size-3.5 shrink-0' />
          </a>
        )
      })}
    </div>
  )
}

interface RichResultViewProps {
  data: Record<string, unknown> | null | undefined
  labels?: Record<string, string>
  emptyText?: string
  compact?: boolean
  className?: string
}

/**
 * 面向业务人员的富文本结果渲染器：
 * 自动识别 Markdown 报告、结构化对象数组表格、文件/链接产物与基础字段，
 * 并保留一键切换「原始 JSON」满足研发排障需求。
 */
export function RichResultView({
  data,
  labels,
  emptyText = '暂无数据',
  compact = false,
  className,
}: RichResultViewProps) {
  const [mode, setMode] = useState<'rich' | 'json'>('rich')
  const entries = Object.entries(data ?? {})

  if (entries.length === 0) {
    return <p className='text-muted-foreground text-sm'>{emptyText}</p>
  }

  return (
    <div
      className={cn('space-y-2.5', className)}
      data-testid='rich-result-view'
    >
      <div className='flex items-center justify-end'>
        <div className='inline-flex items-center rounded-md border bg-muted/40 p-0.5'>
          <Button
            className={cn(
              'h-6 px-2 text-[11px]',
              mode === 'rich' && 'bg-background shadow-2xs'
            )}
            onClick={() => setMode('rich')}
            size='sm'
            type='button'
            variant='ghost'
          >
            <Eye className='size-3' />
            业务视图
          </Button>
          <Button
            className={cn(
              'h-6 px-2 text-[11px]',
              mode === 'json' && 'bg-background shadow-2xs'
            )}
            onClick={() => setMode('json')}
            size='sm'
            type='button'
            variant='ghost'
          >
            <Code2 className='size-3' />
            原始 JSON
          </Button>
        </div>
      </div>

      {mode === 'json' ? (
        <pre className='max-h-72 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs'>
          {JSON.stringify(data, null, 2)}
        </pre>
      ) : (
        <div
          className={cn(
            'flex flex-col rounded-lg border bg-muted/20',
            compact ? 'gap-3 p-2.5' : 'gap-4 p-3.5'
          )}
        >
          {entries.map(([key, value]) => {
            const displayLabel = labels?.[key] ?? KNOWN_FIELD_LABELS[key] ?? key

            if (isMarkdownText(value)) {
              return (
                <div className='space-y-1.5' key={key}>
                  <div className='text-muted-foreground text-xs font-medium'>
                    {displayLabel}
                  </div>
                  <MarkdownBlock content={value} />
                </div>
              )
            }

            if (isArtifactList(value)) {
              return (
                <div className='space-y-1.5' key={key}>
                  <div className='text-muted-foreground text-xs font-medium'>
                    {displayLabel}
                  </div>
                  <ArtifactsBlock items={value} />
                </div>
              )
            }

            if (isTableRowsArray(value)) {
              return (
                <div className='space-y-1.5' key={key}>
                  <div className='text-muted-foreground text-xs font-medium'>
                    {displayLabel}（{value.length} 项）
                  </div>
                  <StructuredTableBlock rows={value} />
                </div>
              )
            }

            if (isHttpUrl(value)) {
              return (
                <div
                  className='flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3'
                  key={key}
                >
                  <span className='text-muted-foreground w-36 shrink-0 text-xs'>
                    {displayLabel}
                  </span>
                  <a
                    className='text-primary inline-flex min-w-0 items-center gap-1 truncate text-xs underline underline-offset-2 sm:text-sm'
                    href={value}
                    rel='noopener noreferrer'
                    target='_blank'
                  >
                    <Link2 className='size-3.5 shrink-0' />
                    <span className='truncate'>{value}</span>
                    <ExternalLink className='size-3 shrink-0' />
                  </a>
                </div>
              )
            }

            if (
              value === null ||
              typeof value === 'string' ||
              typeof value === 'number' ||
              typeof value === 'boolean'
            ) {
              return (
                <div
                  className='flex flex-col gap-1 sm:flex-row sm:gap-3'
                  key={key}
                >
                  <span className='text-muted-foreground w-36 shrink-0 text-xs'>
                    {displayLabel}
                  </span>
                  <span className='min-w-0 flex-1 text-xs leading-relaxed break-words tabular-nums sm:text-sm'>
                    {value === null
                      ? '（空）'
                      : typeof value === 'boolean'
                        ? value
                          ? '是'
                          : '否'
                        : String(value)}
                  </span>
                </div>
              )
            }

            return (
              <div className='space-y-1.5' key={key}>
                <div className='text-muted-foreground text-xs font-medium'>
                  {displayLabel}
                </div>
                <pre className='max-h-40 overflow-auto rounded-md border bg-background p-2.5 font-mono text-xs'>
                  {JSON.stringify(value, null, 2)}
                </pre>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
