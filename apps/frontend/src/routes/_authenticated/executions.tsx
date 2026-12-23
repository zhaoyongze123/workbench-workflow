import { createFileRoute } from '@tanstack/react-router'
import { ExecutionsPage } from '@/features/executions'

export const Route = createFileRoute('/_authenticated/executions')({
  component: ExecutionsPage,
})
