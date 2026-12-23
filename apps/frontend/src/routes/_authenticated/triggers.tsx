import { createFileRoute } from '@tanstack/react-router'
import { TriggersPage } from '@/features/triggers'

export const Route = createFileRoute('/_authenticated/triggers')({
  component: TriggersPage,
})
