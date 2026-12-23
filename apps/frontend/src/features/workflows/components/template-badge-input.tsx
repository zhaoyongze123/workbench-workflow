/**
 * Adapted from vercel-labs/workflow-builder-template
 * components/ui/template-badge-input.tsx (Apache-2.0).
 * Copyright 2025 Vercel, Inc.
 *
 * 本地改动：移除 jotai 与模板插件注册表，改用本项目的 WorkflowEditor 上下文；
 * 节点显示名直接取节点标签，不再解析 action 插件。
 */
import { useEffect, useRef, useState, type ClipboardEvent } from 'react'
import { cn } from '@/lib/utils'
import {
  useEditorNodes,
  useSelectedNodeId,
} from '../store/workflow-editor-store'
import type { EditorNode } from '../types'
import { TemplateAutocomplete } from './template-autocomplete'

export interface TemplateBadgeInputProps {
  value?: string
  onChange?: (value: string) => void
  placeholder?: string
  disabled?: boolean
  className?: string
  id?: string
}

// Helper to check if a template references an existing node
function doesNodeExist(template: string, nodes: EditorNode[]): boolean {
  const match = template.match(/\{\{@([^:]+):([^}]+)\}\}/)
  if (!match) return false

  const nodeId = match[1]
  return nodes.some((n) => n.id === nodeId)
}

// Helper to get display text from template by looking up current node label
function getDisplayTextForTemplate(
  template: string,
  nodes: EditorNode[]
): string {
  const match = template.match(/\{\{@([^:]+):([^}]+)\}\}/)
  if (!match) return template

  const nodeId = match[1]
  const rest = match[2]

  const node = nodes.find((n) => n.id === nodeId)
  if (!node) {
    return rest
  }

  const displayLabel = node.data.label
  const dotIndex = rest.indexOf('.')

  if (dotIndex === -1) {
    return displayLabel || rest
  }

  const field = rest.substring(dotIndex + 1)

  if (!displayLabel) {
    return rest
  }

  return `${displayLabel}.${field}`
}

/**
 * An input component that renders template variables as styled badges
 * Converts {{@nodeId:DisplayName.field}} to badges showing "DisplayName.field"
 */
export function TemplateBadgeInput({
  value = '',
  onChange,
  placeholder,
  disabled,
  className,
  id,
}: TemplateBadgeInputProps) {
  const [isFocused, setIsFocused] = useState(false)
  const contentRef = useRef<HTMLDivElement>(null)
  const [internalValue, setInternalValue] = useState(value)
  const shouldUpdateDisplay = useRef(true)
  const selectedNodeId = useSelectedNodeId()
  const nodes = useEditorNodes()

  const [showAutocomplete, setShowAutocomplete] = useState(false)
  const [autocompletePosition, setAutocompletePosition] = useState({
    top: 0,
    left: 0,
  })
  const [autocompleteFilter, setAutocompleteFilter] = useState('')
  const [atSignPosition, setAtSignPosition] = useState<number | null>(null)
  const pendingCursorPosition = useRef<number | null>(null)

  useEffect(() => {
    if (value !== internalValue && !isFocused) {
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
          const textLength = (node.textContent || '').length
          offset += textLength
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
        }
      }
    }

    return { offset }
  }

  const restoreCursorPosition = (cursorPos: { offset: number } | null) => {
    if (!contentRef.current || !cursorPos) {
      return
    }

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
      container.innerHTML = `<span class="text-muted-foreground pointer-events-none">${placeholder || ''}</span>`
      return
    }

    const pattern = /\{\{@([^:]+):([^}]+)\}\}/g
    let lastIndex = 0
    let match: RegExpExecArray | null

    while ((match = pattern.exec(text)) !== null) {
      const [fullMatch] = match
      const matchStart = match.index

      if (matchStart > lastIndex) {
        const textBefore = text.slice(lastIndex, matchStart)
        const textNode = document.createTextNode(textBefore)
        container.appendChild(textNode)
      }

      const badge = document.createElement('span')
      const nodeExists = doesNodeExist(fullMatch, nodes)
      badge.className = nodeExists
        ? 'inline-flex items-center gap-1 rounded bg-blue-500/10 px-1.5 py-0.5 text-blue-600 dark:text-blue-400 font-mono text-xs border border-blue-500/20 mx-0.5'
        : 'inline-flex items-center gap-1 rounded bg-red-500/10 px-1.5 py-0.5 text-red-600 dark:text-red-400 font-mono text-xs border border-red-500/20 mx-0.5'
      badge.contentEditable = 'false'
      badge.setAttribute('data-template', fullMatch)
      badge.textContent = getDisplayTextForTemplate(fullMatch, nodes)
      container.appendChild(badge)

      lastIndex = pattern.lastIndex
    }

    if (lastIndex < text.length) {
      const textAfter = text.slice(lastIndex)
      const textNode = document.createTextNode(textAfter)
      container.appendChild(textNode)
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
        }
      }
    }

    return result
  }

  const handleInput = () => {
    const newValue = extractValue()

    if (newValue === internalValue) {
      return
    }

    const oldTemplates = (
      internalValue.match(/\{\{@([^:]+):([^}]+)\}\}/g) || []
    ).length
    const newTemplates = (newValue.match(/\{\{@([^:]+):([^}]+)\}\}/g) || [])
      .length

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

      const lastAtSign = newValue.lastIndexOf('@')

      if (lastAtSign !== -1) {
        const filter = newValue.slice(lastAtSign + 1)

        if (!filter.includes(' ')) {
          setAutocompleteFilter(filter)
          setAtSignPosition(lastAtSign)

          if (contentRef.current) {
            const inputRect = contentRef.current.getBoundingClientRect()
            const position = {
              top: inputRect.bottom + window.scrollY + 4,
              left: inputRect.left + window.scrollX,
            }
            setAutocompletePosition(position)
          }
          setShowAutocomplete(true)
        } else {
          setShowAutocomplete(false)
        }
      } else {
        setShowAutocomplete(false)
      }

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

    const lastAtSign = newValue.lastIndexOf('@')

    if (lastAtSign !== -1) {
      const filter = newValue.slice(lastAtSign + 1)

      if (!filter.includes(' ')) {
        setAutocompleteFilter(filter)
        setAtSignPosition(lastAtSign)

        if (contentRef.current) {
          const inputRect = contentRef.current.getBoundingClientRect()
          const position = {
            top: inputRect.bottom + window.scrollY + 4,
            left: inputRect.left + window.scrollX,
          }
          setAutocompletePosition(position)
        }
        setShowAutocomplete(true)
      } else {
        setShowAutocomplete(false)
      }
    } else {
      setShowAutocomplete(false)
    }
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

  useEffect(() => {
    if (shouldUpdateDisplay.current) {
      updateDisplay()
    }
  }, [internalValue, isFocused])

  return (
    <>
      <div
        className={cn(
          'border-input focus-within:ring-ring flex min-h-9 w-full rounded-md border bg-transparent px-3 py-2 text-sm shadow-sm transition-colors focus-within:ring-1 focus-within:outline-none',
          disabled && 'cursor-not-allowed opacity-50',
          className
        )}
      >
        <div
          className='w-full outline-none'
          contentEditable={!disabled}
          id={id}
          onBlur={handleBlur}
          onFocus={handleFocus}
          onInput={handleInput}
          onPaste={handlePaste}
          ref={contentRef}
          role='textbox'
          suppressContentEditableWarning
        />
      </div>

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
