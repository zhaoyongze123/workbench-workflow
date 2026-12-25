import { motion } from 'motion/react'
import { EASE_SMOOTH } from '@/components/motion'
import { cn } from '@/lib/utils'

type MainProps = React.HTMLAttributes<HTMLElement> & {
  fixed?: boolean
  fluid?: boolean
  ref?: React.Ref<HTMLElement>
}

export function Main({ fixed, className, fluid, children, ...props }: MainProps) {
  return (
    <main
      data-layout={fixed ? 'fixed' : 'auto'}
      className={cn(
        'px-4 py-6',

        // If layout is fixed, make the main container flex and grow
        fixed && 'flex grow flex-col overflow-hidden',

        // If layout is not fluid, set the max-width
        !fluid &&
          '@7xl/content:mx-auto @7xl/content:w-full @7xl/content:max-w-7xl',
        className
      )}
      {...props}
    >
      <motion.div
        animate={{ opacity: 1, y: 0 }}
        className={fixed ? 'flex min-h-0 flex-1 flex-col' : undefined}
        initial={{ opacity: 0, y: 6 }}
        transition={{ duration: 0.18, ease: EASE_SMOOTH }}
      >
        {children}
      </motion.div>
    </main>
  )
}
