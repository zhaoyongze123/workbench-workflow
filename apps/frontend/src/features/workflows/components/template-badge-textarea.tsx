/**
 * Adapted from vercel-labs/workflow-builder-template
 * components/ui/template-badge-textarea.tsx (Apache-2.0).
 * Copyright 2025 Vercel, Inc.
 *
 * 本地改动：移除 jotai 与模板插件注册表，改用本项目的 WorkflowEditor 上下文；
 * 在多行容器中保留换行（BR ↔ \n），底层仍保存 Conductor 原生 ${...} 表达式。
 */
import { useEffect, useRef, useState, type ClipboardEvent } from 'react'
import { Eye } from 'lucide-react'
import { parseReferenceExpression } from '@workbench-workflow/contracts'
import { cn } from '@/lib/utils'
import { renderTemplatePreview } from '../lib/data-pinning'
import {
  useEditorNodes,
  useSelectedNodeId,
  useWorkflowEditorStore,
} from '../store/workflow-editor-store'
import type { EditorNode } from '../types'
import { TemplateAutocomplete } from './template-autocomplete'
import { VariablePicker } from './variable-picker'

export interface TemplateBadgeTextareaProps {
  value?: string
  onChange?: (value: string) => void
  placeholder?: string
  disabled?: boolean
  className?: string
  id?: string
  rows?: number
}

const TEMPLATE_EXPRESSION_PATTERN = /\$\{([^}]+)\}/g

function parseToken(token: string) {
  const inner = token.match(/^\$\{([^}]+)\}$/)
  if (!inner) return null
  return parseReferenceExpression(inner[1], token)
}

// 校验引用对象是否存在：流程输入需要 Start 节点，节点/循环引用需要对应稳定 id
function doesReferenceExist(token: string, nodes: EditorNode[]): boolean {
  const parsed = parseToken(token)
  if (!parsed) return false
  if (parsed.kind === 'workflowInput') {
    return nodes.some((node) => node.data.type === 'start')
  }
  if (
    parsed.kind === 'nodeOutput' ||
    parsed.kind === 'loopItem' ||
    parsed.kind === 'loopIndex' ||
    parsed.kind === 'loopVariable'
  ) {
    return nodes.some((node) => node.id === parsed.nodeId)
  }
  return false
}

// 展示层用当前节点标签替换稳定节点 id，底层存储仍为原生表达式
function getDisplayTextForTemplate(token: string, nodes: EditorNode[]): string {
  const parsed = parseToken(token)
  if (!parsed) return token

  if (parsed.kind === 'workflowInput') {
    return `工作流输入${
      parsed.path.length > 0 ? `.${parsed.path.join('.')}` : ''
    }`
  }
  const node = nodes.find((item) => item.id === parsed.nodeId)
  const label = node?.data.label || parsed.nodeId || '未知节点'
  if (parsed.kind === 'loopVariable') {
    return `${label}.变量.${parsed.path.join('.')}`
  }
  if (parsed.kind === 'loopItem') {
    return `${label}.当前元素${
      parsed.path.length > 0 ? `.${parsed.path.join('.')}` : ''
    }`
  }
  if (parsed.kind === 'loopIndex') {
    return `${label}.轮次`
  }
  if (parsed.kind === 'nodeOutput') {
    return `${label}.${parsed.path.join('.')}`
  }
  return parsed.expression
}

/**
 * 多行模板输入：将 ${nodeId.output.field} 渲染为可读 badge，
 * 换行以 <br> 呈现并在取值时还原为 \n。
 */
export function TemplateBadgeTextarea({
  value = '',
  onChange,
  placeholder,
  disabled,
  className,
  id,
  rows = 3,
}: TemplateBadgeTextareaProps) {
  const [isFocused, setIsFocused] = useState(false)
  const contentRef = useRef<HTMLDivElement>(null)
  const [internalValue, setInternalValue] = useState(value)
  const shouldUpdateDisplay = useRef(true)
  const selectedNodeId = useSelectedNodeId()
  const nodes = useEditorNodes()
  const { pinnedSamples } = useWorkflowEditorStore()

  const [showAutocomplete, setShowAutocomplete] = useState(false)
  const [autocompletePosition, setAutocompletePosition] = useState({
    top: 0,
    left: 0,
  })
  const [autocompleteFilter, setAutocompleteFilter] = useState('')
  const [atSignPosition, setAtSignPosition] = useState<number | null>(null)
  const pendingCursorPosition = useRef<number | null>(null)

  useEffect(() => {
    // contenteditable 无法通过 props 直接受控：外部值变化需同步到内部状态
    if (value !== internalValue && !isFocused) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setInternalValue(value)
      shouldUpdateDisplay.current = true
    }
  }, [value, isFocused, internalValue])

  useEffect(() => {
    if (!isFocused && internalValue) {
      shouldUpdateDisplay.current = true
    }
  }, [nodes, isFocused, internalValue])

  const saveCursorPosition = (): { offset: number } | null => {
    if (!contentRef.current) return null

    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0) {
      return null
    }

    const range = selection.getRangeAt(0)
    const preCaretRange = range.cloneRange()
    preCaretRange.selectNodeContents(contentRef.current)
    preCaretRange.setEnd(range.endContainer, range.endOffset)

    let offset = 0
    const walker = document.createTreeWalker(
      contentRef.current,
      NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
      null
    )

    let node: Node | null
    let found = false
    while ((node = walker.nextNode()) && !found) {
      if (node.nodeType === Node.TEXT_NODE) {
        if (node === range.endContainer) {
          offset += range.endOffset
          found = true
        } else {
          offset += (node.textContent || '').length
        }
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const element = node as HTMLElement
        const template = element.getAttribute('data-template')
        if (template) {
          if (
            element.contains(range.endContainer) ||
            element === range.endContainer
          ) {
            offset += template.length
            found = true
          } else {
            offset += template.length
          }
        } else if (element.tagName === 'BR') {
          // 换行在底层值中占 1 个字符
          if (element === range.endContainer || element.contains(range.endContainer)) {
            found = true
          } else {
            offset += 1
          }
        }
      }
    }

    return { offset }
  }

  const restoreCursorPosition = (cursorPos: { offset: number } | null) => {
    if (!contentRef.current || !cursorPos) return

    let offset = 0
    const walker = document.createTreeWalker(
      contentRef.current,
      NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
      null
    )

    let node: Node | null
    let targetNode: Node | null = null
    let targetOffset = 0

    while ((node = walker.nextNode())) {
      if (node.nodeType === Node.TEXT_NODE) {
        const textLength = (node.textContent || '').length
        if (offset + textLength >= cursorPos.offset) {
          targetNode = node
          targetOffset = cursorPos.offset - offset
          break
        }
        offset += textLength
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const element = node as HTMLElement
        const template = element.getAttribute('data-template')
        if (template) {
          if (offset + template.length >= cursorPos.offset) {
            targetNode = element.nextSibling
            targetOffset = 0
            if (!targetNode && element.parentNode) {
              targetNode = document.createTextNode('')
              element.parentNode.appendChild(targetNode)
            }
            break
          }
          offset += template.length
        } else if (element.tagName === 'BR') {
          if (offset + 1 >= cursorPos.offset) {
            targetNode = element.nextSibling
            targetOffset = 0
            if (!targetNode && element.parentNode) {
              targetNode = document.createTextNode('')
              element.parentNode.appendChild(targetNode)
            }
            break
          }
          offset += 1
        }
      }
    }

    if (targetNode) {
      const range = document.createRange()
      const selection = window.getSelection()
      try {
        const finalOffset = Math.min(
          targetOffset,
          targetNode.textContent?.length || 0
        )
        range.setStart(targetNode, finalOffset)
        range.collapse(true)
        selection?.removeAllRanges()
        selection?.addRange(range)
        contentRef.current.focus()
      } catch {
        contentRef.current.focus()
      }
    }
  }

  // 分行插入文本节点与 <br>，保证多行内容在 contenteditable 中正确显示
  const addTextWithLineBreaks = (container: HTMLElement, text: string) => {
    const lines = text.split('\n')
    lines.forEach((line, index) => {
      if (line) {
        container.appendChild(document.createTextNode(line))
      }
      if (index < lines.length - 1) {
        container.appendChild(document.createElement('br'))
      }
    })
  }

  const updateDisplay = () => {
    if (!contentRef.current || !shouldUpdateDisplay.current) return

    const container = contentRef.current
    const text = internalValue || ''

    let cursorPos = isFocused ? saveCursorPosition() : null

    if (pendingCursorPosition.current !== null) {
      cursorPos = { offset: pendingCursorPosition.current }
      pendingCursorPosition.current = null
    }

    container.innerHTML = ''

    if (!text && !isFocused) {
      const hint = document.createElement('span')
      hint.className = 'text-muted-foreground pointer-events-none'
      hint.textContent = placeholder || ''
      container.appendChild(hint)
      return
    }

    const pattern = new RegExp(TEMPLATE_EXPRESSION_PATTERN.source, 'g')
    let lastIndex = 0
    let match: RegExpExecArray | null

    while ((match = pattern.exec(text)) !== null) {
      const fullMatch = match[0]
      const matchStart = match.index

      if (matchStart > lastIndex) {
        addTextWithLineBreaks(container, text.slice(lastIndex, matchStart))
      }

      const badge = document.createElement('span')
      const nodeExists = doesReferenceExist(fullMatch, nodes)
      badge.className = nodeExists
        ? 'inline-flex items-center gap-1 rounded bg-secondary px-1.5 py-0.5 text-secondary-foreground font-mono text-xs border border-border mx-0.5'
        : 'inline-flex items-center gap-1 rounded bg-destructive/10 px-1.5 py-0.5 text-destructive font-mono text-xs border border-destructive/20 mx-0.5'
      badge.contentEditable = 'false'
      badge.setAttribute('data-template', fullMatch)
      badge.textContent = getDisplayTextForTemplate(fullMatch, nodes)
      container.appendChild(badge)

      lastIndex = pattern.lastIndex
    }

    if (lastIndex < text.length) {
      addTextWithLineBreaks(container, text.slice(lastIndex))
    }

    if (container.innerHTML === '' && isFocused) {
      container.innerHTML = '<br>'
    }

    shouldUpdateDisplay.current = false

    if (cursorPos) {
      requestAnimationFrame(() => restoreCursorPosition(cursorPos))
    }
  }

  const extractValue = (): string => {
    if (!contentRef.current) return ''

    let result = ''
    const walker = document.createTreeWalker(
      contentRef.current,
      NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
      null
    )

    let node: Node | null
    while ((node = walker.nextNode())) {
      if (node.nodeType === Node.TEXT_NODE) {
        let parent = node.parentElement
        let isInsideBadge = false
        while (parent && parent !== contentRef.current) {
          if (parent.getAttribute('data-template')) {
            isInsideBadge = true
            break
          }
          parent = parent.parentElement
        }

        if (!isInsideBadge) {
          result += node.textContent
        }
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const element = node as HTMLElement
        const template = element.getAttribute('data-template')
        if (template) {
          result += template
        } else if (element.tagName === 'BR') {
          result += '\n'
        }
      }
    }

    return result
  }

  const showAutocompleteAt = (newValue: string) => {
    const lastAtSign = newValue.lastIndexOf('@')

    if (lastAtSign !== -1) {
      const filter = newValue.slice(lastAtSign + 1)

      if (!filter.includes(' ') && !filter.includes('\n')) {
        setAutocompleteFilter(filter)
        setAtSignPosition(lastAtSign)

        if (contentRef.current) {
          const rect = contentRef.current.getBoundingClientRect()
          setAutocompletePosition({
            top: rect.bottom + 4,
            left: rect.left,
          })
        }
        setShowAutocomplete(true)
        return
      }
    }
    setShowAutocomplete(false)
  }

  const handleInput = () => {
    const newValue = extractValue()

    if (newValue === internalValue) {
      return
    }

    const tokenPattern = new RegExp(TEMPLATE_EXPRESSION_PATTERN.source, 'g')
    const oldTemplates = (internalValue.match(tokenPattern) || []).length
    const newTemplates = (newValue.match(tokenPattern) || []).length

    if (newTemplates > oldTemplates) {
      setInternalValue(newValue)
      onChange?.(newValue)
      shouldUpdateDisplay.current = true
      setShowAutocomplete(false)

      requestAnimationFrame(() => updateDisplay())
      return
    }

    if (newTemplates === oldTemplates && newTemplates > 0) {
      setInternalValue(newValue)
      onChange?.(newValue)
      showAutocompleteAt(newValue)
      return
    }

    if (newTemplates < oldTemplates) {
      setInternalValue(newValue)
      onChange?.(newValue)
      shouldUpdateDisplay.current = true
      requestAnimationFrame(() => updateDisplay())
      return
    }

    setInternalValue(newValue)
    onChange?.(newValue)
    showAutocompleteAt(newValue)
  }

  const insertToken = (token: string) => {
    const current = internalValue || ''
    let insertOffset = current.length
    if (isFocused) {
      const cursor = saveCursorPosition()
      if (cursor) insertOffset = Math.min(cursor.offset, current.length)
    }
    const nextValue =
      current.slice(0, insertOffset) + token + current.slice(insertOffset)

    setInternalValue(nextValue)
    onChange?.(nextValue)
    shouldUpdateDisplay.current = true
    pendingCursorPosition.current = insertOffset + token.length
    setShowAutocomplete(false)
    setIsFocused(true)
    contentRef.current?.focus()
  }

  const handleAutocompleteSelect = (template: string) => {
    if (!contentRef.current || atSignPosition === null) return

    const currentText = extractValue()

    const beforeAt = currentText.slice(0, atSignPosition)
    const afterFilter = currentText.slice(
      atSignPosition + 1 + autocompleteFilter.length
    )
    const newText = beforeAt + template + afterFilter

    const targetCursorPosition = beforeAt.length + template.length

    setInternalValue(newText)
    onChange?.(newText)
    shouldUpdateDisplay.current = true

    setShowAutocomplete(false)
    setAtSignPosition(null)

    pendingCursorPosition.current = targetCursorPosition

    contentRef.current.focus()
  }

  const handleFocus = () => {
    setIsFocused(true)
    shouldUpdateDisplay.current = true
  }

  const handleBlur = () => {
    setTimeout(() => {
      if (document.activeElement === contentRef.current) {
        return
      }
      setIsFocused(false)
      shouldUpdateDisplay.current = true
      setShowAutocomplete(false)
    }, 200)
  }

  const handlePaste = (e: ClipboardEvent<HTMLDivElement>) => {
    e.preventDefault()
    const text = e.clipboardData.getData('text/plain')
    document.execCommand('insertText', false, text)
  }

  // contenteditable 默认 Enter 行为会产生不一致的 DOM，统一插入 <br>
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      document.execCommand('insertLineBreak')
    }
  }

  useEffect(() => {
    if (shouldUpdateDisplay.current) {
      updateDisplay()
    }
    // updateDisplay 依赖最新 DOM 与节点标签，按值/焦点变化触发即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [internalValue, isFocused])

  const minHeight = `${rows * 1.5}rem`
  const preview = renderTemplatePreview(internalValue || '', pinnedSamples)

  return (
    <>
      <div className='relative'>
        <div
          className={cn(
            'border-input focus-within:ring-ring flex w-full rounded-md border bg-transparent px-3 py-2 pr-9 text-sm shadow-sm transition-colors focus-within:ring-1 focus-within:outline-none',
            disabled && 'cursor-not-allowed opacity-50',
            className
          )}
          style={{ minHeight }}
        >
          <div
            className='w-full break-words whitespace-pre-wrap outline-none'
            contentEditable={!disabled}
            id={id}
            onBlur={handleBlur}
            onFocus={handleFocus}
            onInput={handleInput}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            ref={contentRef}
            role='textbox'
            suppressContentEditableWarning
          />
        </div>
        <VariablePicker
          className='absolute top-1 right-1'
          disabled={disabled}
          onSelect={insertToken}
        />
      </div>

      {preview.tokenCount > 0 && preview.resolvedCount > 0 && (
        <div
          className='bg-muted/35 mt-2 rounded-md border p-2.5 text-xs'
          data-testid='template-live-preview'
        >
          <div className='text-muted-foreground mb-1 flex items-center justify-between gap-2 text-[11px]'>
            <span className='inline-flex items-center gap-1 font-medium'>
              <Eye className='size-3' />
              实时渲染预览
            </span>
            <span className='tabular-nums'>
              已代入 {preview.resolvedCount}/{preview.tokenCount} 个变量
            </span>
          </div>
          <p className='text-foreground/90 leading-relaxed whitespace-pre-wrap break-words'>
            {preview.rendered}
          </p>
        </div>
      )}

      <TemplateAutocomplete
        currentNodeId={selectedNodeId || undefined}
        filter={autocompleteFilter}
        isOpen={showAutocomplete}
        onClose={() => setShowAutocomplete(false)}
        onSelect={handleAutocompleteSelect}
        position={autocompletePosition}
      />
    </>
  )
}
