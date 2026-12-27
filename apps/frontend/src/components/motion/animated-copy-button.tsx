import { useEffect, useState } from 'react'
import { Copy } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'

interface AnimatedCopyButtonProps {
  value: string
  displayText?: string
  toastMessage?: string
  title?: string
  className?: string
}

/**
 * 高阶复制微交互按钮（参考 Motion Copy Button）：
 * 点击后触发 blur/scale 切换与 SVG pathLength 自绘对勾，提供克制明确的确认反馈。
 */
export function AnimatedCopyButton({
  value,
  displayText,
  toastMessage = '已复制',
  title = '点击复制',
  className,
}: AnimatedCopyButtonProps) {
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      toast.success(toastMessage)
    } catch {
      toast.error('无法写入剪贴板，请检查浏览器权限')
    }
  }

  return (
    <motion.button
      aria-label={title}
      className={cn(
        'inline-flex items-center gap-1 rounded border bg-muted/40 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground transition-colors hover:text-foreground',
        className
      )}
      onClick={handleCopy}
      title={title}
      type='button'
      whileTap={{ scale: 0.95 }}
    >
      {displayText ? <span>{displayText}</span> : null}
      <span className='relative flex size-3 items-center justify-center'>
        <AnimatePresence initial={false} mode='popLayout'>
          {copied ? (
            <motion.svg
              animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
              className='size-3 text-emerald-600 dark:text-emerald-400'
              exit={{ opacity: 0, scale: 0.7, filter: 'blur(2px)' }}
              fill='none'
              initial={{ opacity: 0, scale: 0.7, filter: 'blur(2px)' }}
              key='check'
              stroke='currentColor'
              strokeLinecap='round'
              strokeLinejoin='round'
              strokeWidth='2.2'
              transition={{ duration: 0.18 }}
              viewBox='0 0 16 16'
            >
              <motion.path
                animate={{ pathLength: 1 }}
                d='M3.5 8.5L6.5 11.5L12.5 4.5'
                initial={{ pathLength: 0 }}
                transition={{ duration: 0.22, ease: 'easeOut' }}
              />
            </motion.svg>
          ) : (
            <motion.span
              animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
              className='flex items-center justify-center'
              exit={{ opacity: 0, scale: 0.7, filter: 'blur(2px)' }}
              initial={{ opacity: 0, scale: 0.7, filter: 'blur(2px)' }}
              key='copy'
              transition={{ duration: 0.16 }}
            >
              <Copy className='size-3' />
            </motion.span>
          )}
        </AnimatePresence>
      </span>
    </motion.button>
  )
}
