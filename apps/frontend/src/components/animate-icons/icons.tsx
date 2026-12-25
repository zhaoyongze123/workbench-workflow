import { motion } from 'motion/react'
import { SPRING_SNAPPY } from '@/components/motion'
import { IconStateShell } from './icon-context'
import { useAnimatedIconContext } from './icon-state'

interface AnimatedIconProps {
  className?: string
}

const SVG_BASE = {
  fill: 'none',
  stroke: 'currentColor',
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  strokeWidth: 2,
  viewBox: '0 0 24 24',
}

/** 刷新图标：悬浮轻旋 65°、加载连续旋转、完成自绘对勾 */
export function AnimatedRefreshIcon({ className }: AnimatedIconProps) {
  const { hovered, state } = useAnimatedIconContext()
  const isLoading = state === 'loading'

  return (
    <IconStateShell className={className} iconKey='refresh'>
      <motion.svg
        {...SVG_BASE}
        animate={
          isLoading
            ? { rotate: 360 }
            : { rotate: hovered ? 65 : 0 }
        }
        aria-hidden='true'
        className='size-full'
        transition={
          isLoading
            ? { duration: 0.85, ease: 'linear', repeat: Infinity }
            : SPRING_SNAPPY
        }
      >
        <path d='M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8' />
        <path d='M21 3v5h-5' />
        <path d='M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16' />
        <path d='M8 16H3v5' />
      </motion.svg>
    </IconStateShell>
  )
}

/** 加号图标：悬浮干脆旋转 90° */
export function AnimatedPlusIcon({ className }: AnimatedIconProps) {
  const { hovered } = useAnimatedIconContext()

  return (
    <IconStateShell className={className} iconKey='plus'>
      <motion.svg
        {...SVG_BASE}
        animate={{ rotate: hovered ? 90 : 0 }}
        aria-hidden='true'
        className='size-full'
        transition={SPRING_SNAPPY}
      >
        <path d='M5 12h14' />
        <path d='M12 5v14' />
      </motion.svg>
    </IconStateShell>
  )
}

/** 播放/运行图标：悬浮轻推前移 */
export function AnimatedPlayIcon({ className }: AnimatedIconProps) {
  const { hovered } = useAnimatedIconContext()

  return (
    <IconStateShell className={className} iconKey='play'>
      <motion.svg
        {...SVG_BASE}
        animate={hovered ? { x: 1.5, scale: 1.08 } : { x: 0, scale: 1 }}
        aria-hidden='true'
        className='size-full'
        transition={SPRING_SNAPPY}
      >
        <polygon points='6 3 20 12 6 21 6 3' />
      </motion.svg>
    </IconStateShell>
  )
}

/** 上传图标：悬浮时箭头向上轻跃，底座保持稳固 */
export function AnimatedUploadIcon({ className }: AnimatedIconProps) {
  const { hovered } = useAnimatedIconContext()

  return (
    <IconStateShell className={className} iconKey='upload'>
      <svg {...SVG_BASE} aria-hidden='true' className='size-full overflow-visible'>
        <path d='M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' />
        <motion.g
          animate={hovered ? { y: -2.5 } : { y: 0 }}
          transition={SPRING_SNAPPY}
        >
          <polyline points='17 8 12 3 7 8' />
          <line x1='12' x2='12' y1='3' y2='15' />
        </motion.g>
      </svg>
    </IconStateShell>
  )
}

/** 下载图标：悬浮时箭头向下轻探，底座保持稳固 */
export function AnimatedDownloadIcon({ className }: AnimatedIconProps) {
  const { hovered } = useAnimatedIconContext()

  return (
    <IconStateShell className={className} iconKey='download'>
      <svg {...SVG_BASE} aria-hidden='true' className='size-full overflow-visible'>
        <path d='M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' />
        <motion.g
          animate={hovered ? { y: 2.5 } : { y: 0 }}
          transition={SPRING_SNAPPY}
        >
          <polyline points='7 10 12 15 17 10' />
          <line x1='12' x2='12' y1='15' y2='3' />
        </motion.g>
      </svg>
    </IconStateShell>
  )
}

/** 删除图标（参考 lucide-animated Trash）：悬浮时桶盖微掀，桶身稳固 */
export function AnimatedTrashIcon({ className }: AnimatedIconProps) {
  const { hovered } = useAnimatedIconContext()

  return (
    <IconStateShell className={className} iconKey='trash'>
      <svg {...SVG_BASE} aria-hidden='true' className='size-full overflow-visible'>
        <motion.g
          animate={hovered ? { y: -1.5, rotate: -12 } : { y: 0, rotate: 0 }}
          style={{ originX: '12px', originY: '6px' }}
          transition={SPRING_SNAPPY}
        >
          <path d='M3 6h18' />
          <path d='M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2' />
        </motion.g>
        <path d='M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6' />
        <line x1='10' x2='10' y1='11' y2='17' />
        <line x1='14' x2='14' y1='11' y2='17' />
      </svg>
    </IconStateShell>
  )
}

/** 重跑/回退图标：悬浮逆时针轻旋 -45°，加载中连续旋转 */
export function AnimatedRotateCcwIcon({ className }: AnimatedIconProps) {
  const { hovered, state } = useAnimatedIconContext()
  const isLoading = state === 'loading'

  return (
    <IconStateShell className={className} iconKey='rotate-ccw'>
      <motion.svg
        {...SVG_BASE}
        animate={
          isLoading
            ? { rotate: -360 }
            : { rotate: hovered ? -45 : 0 }
        }
        aria-hidden='true'
        className='size-full'
        transition={
          isLoading
            ? { duration: 0.85, ease: 'linear', repeat: Infinity }
            : SPRING_SNAPPY
        }
      >
        <path d='M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8' />
        <path d='M3 3v5h5' />
      </motion.svg>
    </IconStateShell>
  )
}

/** 编辑铅笔图标：悬浮时轻巧摆动 */
export function AnimatedPencilIcon({ className }: AnimatedIconProps) {
  const { hovered } = useAnimatedIconContext()

  return (
    <IconStateShell className={className} iconKey='pencil'>
      <motion.svg
        {...SVG_BASE}
        animate={hovered ? { rotate: [0, -10, 6, 0] } : { rotate: 0 }}
        aria-hidden='true'
        className='size-full'
        transition={{ duration: 0.35, ease: 'easeInOut' }}
      >
        <path d='M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z' />
        <path d='m15 5 4 4' />
      </motion.svg>
    </IconStateShell>
  )
}

/** 复制图标：悬浮前景卡片轻错位，点击完成切换为翠绿自绘对勾 */
export function AnimatedCopyIcon({ className }: AnimatedIconProps) {
  const { hovered } = useAnimatedIconContext()

  return (
    <IconStateShell className={className} iconKey='copy'>
      <svg {...SVG_BASE} aria-hidden='true' className='size-full overflow-visible'>
        <motion.rect
          animate={hovered ? { x: 1, y: -1 } : { x: 0, y: 0 }}
          height='14'
          rx='2'
          ry='2'
          transition={SPRING_SNAPPY}
          width='14'
          x='8'
          y='8'
        />
        <motion.path
          animate={hovered ? { x: -1, y: 1 } : { x: 0, y: 0 }}
          d='M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'
          transition={SPRING_SNAPPY}
        />
      </svg>
    </IconStateShell>
  )
}

/** 右箭头图标：悬浮向右轻滑 */
export function AnimatedArrowRightIcon({ className }: AnimatedIconProps) {
  const { hovered } = useAnimatedIconContext()

  return (
    <IconStateShell className={className} iconKey='arrow-right'>
      <motion.svg
        {...SVG_BASE}
        animate={hovered ? { x: 2.5 } : { x: 0 }}
        aria-hidden='true'
        className='size-full'
        transition={SPRING_SNAPPY}
      >
        <path d='M5 12h14' />
        <path d='m12 5 7 7-7 7' />
      </motion.svg>
    </IconStateShell>
  )
}

/** 搜索放大镜图标：悬浮轻放大偏转 */
export function AnimatedSearchIcon({ className }: AnimatedIconProps) {
  const { hovered } = useAnimatedIconContext()

  return (
    <IconStateShell className={className} iconKey='search'>
      <motion.svg
        {...SVG_BASE}
        animate={
          hovered ? { scale: 1.12, rotate: -10 } : { scale: 1, rotate: 0 }
        }
        aria-hidden='true'
        className='size-full'
        transition={SPRING_SNAPPY}
      >
        <circle cx='11' cy='11' r='8' />
        <path d='m21 21-4.3-4.3' />
      </motion.svg>
    </IconStateShell>
  )
}
