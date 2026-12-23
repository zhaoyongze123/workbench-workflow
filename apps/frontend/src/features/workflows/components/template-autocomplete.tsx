/**
 * Adapted from vercel-labs/workflow-builder-template
 * components/ui/template-autocomplete.tsx (Apache-2.0).
 * Copyright 2025 Vercel, Inc.
 *
 * 本地改动：移除 jotai 与模板插件注册表，改用本项目的 WorkflowEditor 上下文；
 * 变量候选来自上游节点显式声明的 outputSchema，不再内置 HTTP/数据库/trigger 等业务节点字段。
 */
import { Check } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/lib/utils'
import {
  useEditorEdges,
  useEditorNodes,
} from '../store/workflow-editor-store'
import type { EditorNode, SchemaField } from '../types'

type TemplateAutocompleteProps = {
  isOpen: boolean
  position: { top: number; left: number }
  onSelect: (template: string) => void
  onClose: () => void
  currentNodeId?: string
  filter?: string
}

const getNodeDisplayName = (node: EditorNode): string =>
  node.data.label || node.data.type

// Convert schema fields to field descriptions
const schemaToFields = (
  schema: SchemaField[],
  prefix = ''
): Array<{ field: string; description: string }> => {
  const fields: Array<{ field: string; description: string }> = []

  for (const schemaField of schema) {
    const fieldPath = prefix
      ? `${prefix}.${schemaField.name}`
      : schemaField.name
    const typeLabel =
      schemaField.type === 'array'
        ? `${schemaField.itemType}[]`
        : schemaField.type
    const description = schemaField.description || typeLabel

    fields.push({ field: fieldPath, description })

    if (
      schemaField.type === 'object' &&
      schemaField.fields &&
      schemaField.fields.length > 0
    ) {
      fields.push(...schemaToFields(schemaField.fields, fieldPath))
    }

    if (
      schemaField.type === 'array' &&
      schemaField.itemType === 'object' &&
      schemaField.fields &&
      schemaField.fields.length > 0
    ) {
      const arrayItemPath = `${fieldPath}[0]`
      fields.push(...schemaToFields(schemaField.fields, arrayItemPath))
    }
  }

  return fields
}

// 输出约定未声明的节点仅暴露整体 data 字段，符合“按需声明、不伪造输出字段”的产品规则
const getNodeFields = (node: EditorNode) => {
  const schema = node.data.outputSchema
  if (schema && schema.length > 0) {
    return schemaToFields(schema)
  }
  return [{ field: 'data', description: 'Output data' }]
}

export function TemplateAutocomplete({
  isOpen,
  position,
  onSelect,
  onClose,
  currentNodeId,
  filter = '',
}: TemplateAutocompleteProps) {
  const nodes = useEditorNodes()
  const edges = useEditorEdges()
  const [selectedIndex, setSelectedIndex] = useState(0)
  const menuRef = useRef<HTMLDivElement>(null)
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    setMounted(true)
    return () => setMounted(false)
  }, [])

  // Find all nodes that come before the current node
  const getUpstreamNodes = () => {
    if (!currentNodeId) {
      return []
    }

    const visited = new Set<string>()
    const upstream: string[] = []

    const traverse = (nodeId: string) => {
      if (visited.has(nodeId)) {
        return
      }
      visited.add(nodeId)

      const incomingEdges = edges.filter((edge) => edge.target === nodeId)
      for (const edge of incomingEdges) {
        upstream.push(edge.source)
        traverse(edge.source)
      }
    }

    traverse(currentNodeId)

    return nodes.filter((node) => upstream.includes(node.id))
  }

  const upstreamNodes = getUpstreamNodes()

  const options: Array<{
    type: 'node' | 'field'
    nodeId: string
    nodeName: string
    field?: string
    description?: string
    template: string
  }> = []

  for (const node of upstreamNodes) {
    const nodeName = getNodeDisplayName(node)
    const fields = getNodeFields(node)

    options.push({
      type: 'node',
      nodeId: node.id,
      nodeName,
      template: `{{@${node.id}:${nodeName}}}`,
    })

    for (const field of fields) {
      options.push({
        type: 'field',
        nodeId: node.id,
        nodeName,
        field: field.field,
        description: field.description,
        template: `{{@${node.id}:${nodeName}.${field.field}}}`,
      })
    }
  }

  const filteredOptions = filter
    ? options.filter(
        (opt) =>
          opt.nodeName.toLowerCase().includes(filter.toLowerCase()) ||
          (opt.field && opt.field.toLowerCase().includes(filter.toLowerCase()))
      )
    : options

  useEffect(() => {
    setSelectedIndex(0)
  }, [filter])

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
            onSelect(filteredOptions[selectedIndex].template)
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

  if (!isOpen || filteredOptions.length === 0 || !mounted) {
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
            key={`${option.nodeId}-${option.field || 'root'}`}
            onClick={() => onSelect(option.template)}
            onMouseEnter={() => setSelectedIndex(index)}
          >
            <div className='flex-1'>
              <div className='font-medium'>
                {option.type === 'node' ? (
                  option.nodeName
                ) : (
                  <>
                    <span className='text-muted-foreground'>
                      {option.nodeName}.
                    </span>
                    {option.field}
                  </>
                )}
              </div>
              {option.description && (
                <div className='text-muted-foreground text-xs'>
                  {option.description}
                </div>
              )}
            </div>
            {index === selectedIndex && <Check className='h-4 w-4' />}
          </div>
        ))}
      </div>
    </div>
  )

  return createPortal(menuContent, document.body)
}
