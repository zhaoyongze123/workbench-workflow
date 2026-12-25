/**
 * B 端专业工作台克制动效预设：
 * - SPRING_SNAPPY：共享元素滑块（Tab / SegmentedControl / 侧栏指示条）
 * - SPRING_GENTLE：浮层入场、卡片布局重排、折叠展开
 * - EASE_SMOOTH：文字与渐显过渡
 */
export const SPRING_SNAPPY = {
  type: 'spring' as const,
  stiffness: 440,
  damping: 34,
  mass: 0.8,
}

export const SPRING_GENTLE = {
  type: 'spring' as const,
  stiffness: 320,
  damping: 28,
  mass: 0.9,
}

export const EASE_SMOOTH = [0.22, 1, 0.36, 1] as const
