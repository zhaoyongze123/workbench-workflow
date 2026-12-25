import { parseReferenceExpression } from '@workbench-workflow/contracts'
import type { EditorNode } from '../types'

export const TEMPLATE_EXPRESSION_PATTERN = /\$\{([^}]+)\}/g

function parseToken(token: string) {
  const inner = token.match(/^\$\{([^}]+)\}$/)
  if (!inner) return null
  return parseReferenceExpression(inner[1], token)
}

/** 校验引用对象是否存在：流程输入需要 Start 节点，节点/循环引用需要对应稳定 id */
export function doesReferenceExist(token: string, nodes: EditorNode[]): boolean {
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

/** 展示层用当前节点标签替换稳定节点 id，底层存储仍为原生表达式 */
export function getDisplayTextForTemplate(
  token: string,
  nodes: EditorNode[]
): string {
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

function asTemplateBadge(node: Node | null): HTMLElement | null {
  if (!node || node.nodeType !== Node.ELEMENT_NODE) return null
  const el = node as HTMLElement
  return el.getAttribute('data-template') ? el : null
}

/**
 * 在折叠选区时查找紧邻光标前（Backspace）或后（Delete）的不可编辑变量徽章，
 * 解决 contenteditable="false" 在 <br> 后或空文本节点边缘无法被浏览器直接删除的问题。
 */
export function findAdjacentTemplateBadge(
  container: HTMLElement,
  direction: 'backward' | 'forward'
): HTMLElement | null {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  if (!range.collapsed) return null

  const { startContainer, startOffset } = range
  if (!container.contains(startContainer)) return null

  if (startContainer.nodeType === Node.TEXT_NODE) {
    const text = startContainer.textContent ?? ''
    if (direction === 'backward' && startOffset === 0) {
      let prev = startContainer.previousSibling
      while (prev && prev.nodeType === Node.TEXT_NODE && !(prev.textContent ?? '')) {
        prev = prev.previousSibling
      }
      return asTemplateBadge(prev)
    }
    if (direction === 'forward' && startOffset === text.length) {
      let next = startContainer.nextSibling
      while (next && next.nodeType === Node.TEXT_NODE && !(next.textContent ?? '')) {
        next = next.nextSibling
      }
      return asTemplateBadge(next)
    }
    return null
  }

  if (startContainer.nodeType === Node.ELEMENT_NODE) {
    const el = startContainer as HTMLElement
    const badgeAncestor = el.closest('[data-template]') as HTMLElement | null
    if (badgeAncestor && container.contains(badgeAncestor)) {
      return badgeAncestor
    }
    const targetChild =
      direction === 'backward'
        ? el.childNodes[startOffset - 1] ?? null
        : el.childNodes[startOffset] ?? null
    return asTemplateBadge(targetChild)
  }

  return null
}

/** 移除变量徽章并将光标稳定落回原位 */
export function removeBadgeAndRestoreCaret(
  container: HTMLElement,
  badge: HTMLElement
): void {
  const parent = badge.parentNode
  if (!parent) return
  const index = Array.prototype.indexOf.call(parent.childNodes, badge)
  badge.remove()

  const selection = window.getSelection()
  if (selection && document.activeElement === container) {
    try {
      const nextRange = document.createRange()
      const safeIndex = Math.max(0, Math.min(index, parent.childNodes.length))
      nextRange.setStart(parent, safeIndex)
      nextRange.collapse(true)
      selection.removeAllRanges()
      selection.addRange(nextRange)
    } catch {
      // 忽略选区恢复失败
    }
  }
}

/** 构造带可点击删除按钮（×）的变量徽章 DOM */
export function createTemplateBadgeElement(params: {
  template: string
  displayText: string
  exists: boolean
  disabled?: boolean
  onRemove: (badge: HTMLElement) => void
}): HTMLElement {
  const badge = document.createElement('span')
  badge.className = params.exists
    ? 'inline-flex items-center gap-1 rounded bg-secondary px-1.5 py-0.5 text-secondary-foreground font-mono text-xs border border-border mx-0.5 align-baseline'
    : 'inline-flex items-center gap-1 rounded bg-destructive/10 px-1.5 py-0.5 text-destructive font-mono text-xs border border-destructive/20 mx-0.5 align-baseline'
  badge.contentEditable = 'false'
  badge.setAttribute('data-template', params.template)

  const labelSpan = document.createElement('span')
  labelSpan.textContent = params.displayText
  badge.appendChild(labelSpan)

  if (!params.disabled) {
    const removeBtn = document.createElement('button')
    removeBtn.type = 'button'
    removeBtn.setAttribute('aria-label', `移除变量 ${params.displayText}`)
    removeBtn.setAttribute('data-remove-badge', 'true')
    removeBtn.className =
      'ml-0.5 inline-flex size-3.5 items-center justify-center rounded-sm text-[11px] leading-none opacity-65 hover:bg-foreground/10 hover:opacity-100 focus:outline-none cursor-pointer'
    removeBtn.textContent = '×'
    removeBtn.onmousedown = (e) => {
      // 阻止抢占焦点触发 contenteditable blur 重绘竞态
      e.preventDefault()
      e.stopPropagation()
    }
    removeBtn.onclick = (e) => {
      e.preventDefault()
      e.stopPropagation()
      params.onRemove(badge)
    }
    badge.appendChild(removeBtn)
  }

  return badge
}
