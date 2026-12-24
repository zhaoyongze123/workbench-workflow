/**
 * Adapted from vercel-labs/workflow-builder-template
 * components/ui/template-autocomplete.tsx (Apache-2.0).
 * Copyright 2025 Vercel, Inc.
 *
 * 本地改动：候选变量来自 contracts 的控制结构数据流可见性分析，
 * 插入值为 Conductor 原生 ${...} 表达式，引用标识使用稳定节点 id 而非显示名。
 */
import { Check } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { VisibleVariable } from '@workbench-workflow/contracts'
import { cn } from '@/lib/utils'
import {
  useSelectedNodeId,
  useVisibleVariables,
} from '../store/workflow-editor-store'

type TemplateAutocompleteProps = {
  isOpen: boolean
  position: { top: number; left: number }
  onSelect: (template: string) => void
  onClose: () => void
  currentNodeId?: string
  filter?: string
}

function describeVariable(variable: VisibleVariable): string {
  if (variable.source === 'workflowInput') {
    return `工作流输入.${variable.path.join('.')}`
  }
  if (variable.source === 'loopVariable') {
    return `${variable.nodeLabel}.变量.${variable.description || variable.path.join('.')}`
  }
  if (variable.source === 'loopItem') {
    return `${variable.nodeLabel}.当前元素${
      variable.path.length > 0 ? `.${variable.path.join('.')}` : ''
    }`
  }
  if (variable.source === 'loopIndex') {
    return `${variable.nodeLabel}.轮次`
  }
  return `${variable.nodeLabel}.${variable.path.join('.')}`
}

function describeVariableMeta(variable: VisibleVariable): string {
  const typeLabel =
    variable.itemType
      ? `${variable.itemType}[]`
      : variable.type === 'any'
        ? '变量'
        : variable.type
  return variable.description
    ? `${typeLabel} · ${variable.description}`
    : typeLabel
}

export function TemplateAutocomplete({
  isOpen,
  position,
  onSelect,
  onClose,
  currentNodeId,
  filter = '',
}: TemplateAutocompleteProps) {
  const selectedNodeId = useSelectedNodeId()
  const variables = useVisibleVariables(currentNodeId ?? selectedNodeId)
  const [selectionState, setSelectionState] = useState({
    filter,
    index: 0,
  })
  const menuRef = useRef<HTMLDivElement>(null)
  const selectedIndex =
    selectionState.filter === filter ? selectionState.index : 0

  const setSelectedIndex = (updater: number | ((prev: number) => number)) => {
    setSelectionState((prev) => {
      const current = prev.filter === filter ? prev.index : 0
      const next = typeof updater === 'function' ? updater(current) : updater
      return { filter, index: next }
    })
  }

  const options = variables.map((variable) => ({
    token: variable.token,
    label: describeVariable(variable),
    meta: describeVariableMeta(variable),
    searchText: `${describeVariable(variable)} ${variable.description ?? ''} ${
      variable.token
    }`.toLowerCase(),
  }))

  const normalizedFilter = filter.trim().toLowerCase()
  const filteredOptions = normalizedFilter
    ? options.filter((option) => option.searchText.includes(normalizedFilter))
    : options

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isOpen) return

      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault()
          setSelectedIndex((prev) =>
            prev < filteredOptions.length - 1 ? prev + 1 : prev
          )
          break
        case 'ArrowUp':
          e.preventDefault()
          setSelectedIndex((prev) => (prev > 0 ? prev - 1 : prev))
          break
        case 'Enter':
          e.preventDefault()
          if (filteredOptions[selectedIndex]) {
            onSelect(filteredOptions[selectedIndex].token)
          }
          break
        case 'Escape':
          e.preventDefault()
          onClose()
          break
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, filteredOptions, selectedIndex, onSelect, onClose])

  useEffect(() => {
    if (menuRef.current) {
      const selectedElement = menuRef.current.children[
        selectedIndex
      ] as HTMLElement | undefined
      if (selectedElement) {
        selectedElement.scrollIntoView({ block: 'nearest' })
      }
    }
  }, [selectedIndex])

  if (!isOpen || filteredOptions.length === 0 || typeof document === 'undefined') {
    return null
  }

  const adjustedPosition = {
    top: Math.min(position.top, window.innerHeight - 300),
    left: Math.min(position.left, window.innerWidth - 320),
  }

  const menuContent = (
    <div
      className='bg-popover text-popover-foreground fixed z-[9999] w-80 rounded-lg border p-1 shadow-md'
      ref={menuRef}
      style={{
        top: `${adjustedPosition.top}px`,
        left: `${adjustedPosition.left}px`,
      }}
    >
      <div className='max-h-60 overflow-y-auto'>
        {filteredOptions.map((option, index) => (
          <div
            className={cn(
              'flex cursor-pointer items-center justify-between rounded px-2 py-1.5 text-sm transition-colors',
              index === selectedIndex
                ? 'bg-accent text-accent-foreground'
                : 'hover:bg-accent/50'
            )}
            key={option.token}
            onClick={() => onSelect(option.token)}
            onMouseEnter={() => setSelectedIndex(index)}
          >
            <div className='flex-1'>
              <div className='font-medium'>{option.label}</div>
              <div className='text-muted-foreground text-xs'>{option.meta}</div>
            </div>
            {index === selectedIndex && <Check className='h-4 w-4' />}
          </div>
        ))}
      </div>
    </div>
  )

  return createPortal(menuContent, document.body)
}
