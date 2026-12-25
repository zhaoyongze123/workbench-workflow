import { type QueryClient } from '@tanstack/react-query'
import { createRootRouteWithContext, Outlet } from '@tanstack/react-router'
import { MotionConfig } from 'motion/react'
import { Toaster } from '@/components/ui/sonner'
import { NavigationProgress } from '@/components/navigation-progress'
import { GeneralError } from '@/features/errors/general-error'
import { NotFoundError } from '@/features/errors/not-found-error'

export const Route = createRootRouteWithContext<{
  queryClient: QueryClient
}>()({
  component: () => {
    return (
      <MotionConfig reducedMotion='user'>
        <NavigationProgress />
        <Outlet />
        <Toaster duration={4000} position='bottom-right' />
      </MotionConfig>
    )
  },
  notFoundComponent: NotFoundError,
  errorComponent: GeneralError,
})
