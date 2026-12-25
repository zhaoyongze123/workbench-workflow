import { useEffect } from 'react'
import { motion, useMotionValue, useSpring, useTransform } from 'motion/react'
import { cn } from '@/lib/utils'

interface AnimatedNumberProps {
  value: number
  className?: string
  suffix?: string
}

/**
 * 基于 useSpring 的数字平滑滚动计数器（参考 Motion Stats Counter）：
 * 仅在数值变化时以物理弹簧平滑过渡，始终保持 tabular-nums 对齐。
 */
export function AnimatedNumber({
  value,
  className,
  suffix,
}: AnimatedNumberProps) {
  const motionValue = useMotionValue(value)
  const spring = useSpring(motionValue, {
    stiffness: 180,
    damping: 24,
    mass: 0.7,
  })
  const display = useTransform(spring, (current) =>
    Math.round(current).toLocaleString('zh-CN')
  )

  useEffect(() => {
    motionValue.set(value)
  }, [motionValue, value])

  return (
    <span className={cn('inline-flex items-baseline tabular-nums', className)}>
      <motion.span>{display}</motion.span>
      {suffix ? <span>{suffix}</span> : null}
    </span>
  )
}
