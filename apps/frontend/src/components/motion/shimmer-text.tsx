import { motion } from 'motion/react'
import { cn } from '@/lib/utils'

interface ShimmerTextProps {
  children: string
  className?: string
}

/**
 * AI Agent 执行态微光文字：
 * 用于「正在执行」等实时态指示，柔和渐变扫光不喧宾夺主。
 */
export function ShimmerText({ children, className }: ShimmerTextProps) {
  return (
    <motion.span
      animate={{ backgroundPosition: ['200% 0%', '-200% 0%'] }}
      className={cn(
        'inline-block bg-clip-text text-transparent',
        className
      )}
      style={{
        backgroundImage:
          'linear-gradient(110deg, var(--muted-foreground) 35%, var(--foreground) 50%, var(--muted-foreground) 65%)',
        backgroundSize: '200% 100%',
      }}
      transition={{
        duration: 2.2,
        ease: 'linear',
        repeat: Infinity,
      }}
    >
      {children}
    </motion.span>
  )
}
