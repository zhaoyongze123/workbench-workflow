import { useState, type ReactNode } from 'react'
import { Slot } from '@radix-ui/react-slot'
import { AnimatePresence, motion } from 'motion/react'
import { cn } from '@/lib/utils'
import {
  AnimatedIconContext,
  useAnimatedIconContext,
  type AnimatedIconState,
} from './icon-state'

interface AnimatedIconTriggerProps {
  children: ReactNode
  asChild?: boolean
  state?: AnimatedIconState
  className?: string
}

/**
 * 图标状态触发器（参考 Animate UI <AnimateIcon animateOnHover asChild>）：
 * 包裹任意 shadcn Button / Link，鼠标悬浮在按钮任意区域即触发子图标微动效；
 * 同时通过 state='idle' | 'loading' | 'done' 统一驱动加载中与完成自绘对勾状态。
 */
export function AnimatedIconTrigger({
  children,
  asChild = false,
  state = 'idle',
  className,
}: AnimatedIconTriggerProps) {
  const [hovered, setHovered] = useState(false)
  const Comp = asChild ? Slot : 'span'

  return (
    <AnimatedIconContext.Provider value={{ hovered, state }}>
      <Comp
        className={asChild ? className : cn('inline-flex items-center', className)}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        {children}
      </Comp>
    </AnimatedIconContext.Provider>
  )
}

interface IconStateShellProps {
  children: ReactNode
  className?: string
  iconKey?: string
}

/**
 * 图标态切换外壳：当 state === 'done' 时，通过 blur/scale + SVG pathLength
 * 平滑切换为翠绿色自绘对勾，完成后自动恢复原图标，保持按钮尺寸零跳动。
 */
export function IconStateShell({
  children,
  className,
  iconKey = 'icon',
}: IconStateShellProps) {
  const { state } = useAnimatedIconContext()

  return (
    <span
      className={cn(
        'relative inline-flex size-4 shrink-0 items-center justify-center',
        className
      )}
    >
      <AnimatePresence initial={false} mode='popLayout'>
        {state === 'done' ? (
          <motion.svg
            animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
            aria-hidden='true'
            className='size-full text-emerald-600 dark:text-emerald-400'
            exit={{ opacity: 0, scale: 0.7, filter: 'blur(2px)' }}
            fill='none'
            initial={{ opacity: 0, scale: 0.7, filter: 'blur(2px)' }}
            key='done'
            stroke='currentColor'
            strokeLinecap='round'
            strokeLinejoin='round'
            strokeWidth={2.2}
            transition={{ duration: 0.16 }}
            viewBox='0 0 24 24'
          >
            <motion.path
              animate={{ pathLength: 1 }}
              d='M5 13l4 4L19 7'
              initial={{ pathLength: 0 }}
              transition={{ duration: 0.22, ease: 'easeOut' }}
            />
          </motion.svg>
        ) : (
          <motion.span
            animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
            className='inline-flex size-full items-center justify-center'
            exit={{ opacity: 0, scale: 0.75, filter: 'blur(2px)' }}
            initial={{ opacity: 0, scale: 0.75, filter: 'blur(2px)' }}
            key={iconKey}
            transition={{ duration: 0.14 }}
          >
            {children}
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  )
}
