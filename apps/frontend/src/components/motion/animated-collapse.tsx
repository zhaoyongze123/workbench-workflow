import type { ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { EASE_SMOOTH } from './motion-presets'

interface AnimatedCollapseProps {
  open: boolean
  children: ReactNode
  className?: string
}

/**
 * 高度平滑变形折叠容器（参考 Motion Accordion）：
 * 展开/收起时平滑过渡高度与透明度，避免运行日志展开瞬间跳动。
 */
export function AnimatedCollapse({
  open,
  children,
  className,
}: AnimatedCollapseProps) {
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          animate={{ height: 'auto', opacity: 1 }}
          className={className}
          exit={{ height: 0, opacity: 0 }}
          initial={{ height: 0, opacity: 0 }}
          style={{ overflow: 'hidden' }}
          transition={{ duration: 0.2, ease: EASE_SMOOTH }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  )
}
