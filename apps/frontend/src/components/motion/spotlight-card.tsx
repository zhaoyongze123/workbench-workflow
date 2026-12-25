import type { MouseEvent, ReactNode } from 'react'
import { motion, useMotionTemplate, useMotionValue } from 'motion/react'
import { cn } from '@/lib/utils'
import { EASE_SMOOTH, SPRING_GENTLE } from './motion-presets'

interface MotionSpotlightCardProps {
  children: ReactNode
  className?: string
  /** 错峰入场延迟（秒） */
  delay?: number
  /** 列表筛选/排序时平滑重排 */
  layout?: boolean | 'position'
}

/**
 * Linear / Vercel 风格指针聚光卡片：
 * 使用 MotionValue + useMotionTemplate 驱动径向光晕，鼠标移动零 React 重渲染。
 */
export function MotionSpotlightCard({
  children,
  className,
  delay = 0,
  layout = false,
}: MotionSpotlightCardProps) {
  const mouseX = useMotionValue(-999)
  const mouseY = useMotionValue(-999)

  const spotlightBg = useMotionTemplate`radial-gradient(280px circle at ${mouseX}px ${mouseY}px, color-mix(in oklab, var(--foreground) 6%, transparent), transparent 80%)`

  const handleMouseMove = (event: MouseEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    mouseX.set(event.clientX - rect.left)
    mouseY.set(event.clientY - rect.top)
  }

  return (
    <motion.div
      animate={{ opacity: 1, y: 0 }}
      className={cn('group/spotlight relative', className)}
      initial={{ opacity: 0, y: 8 }}
      layout={layout}
      onMouseMove={handleMouseMove}
      transition={{
        opacity: { duration: 0.24, delay, ease: EASE_SMOOTH },
        y: { duration: 0.24, delay, ease: EASE_SMOOTH },
        layout: SPRING_GENTLE,
      }}
    >
      <motion.div
        aria-hidden='true'
        className='pointer-events-none absolute inset-px z-10 rounded-xl opacity-0 transition-opacity duration-300 group-hover/spotlight:opacity-100'
        style={{ background: spotlightBg }}
      />
      {children}
    </motion.div>
  )
}
