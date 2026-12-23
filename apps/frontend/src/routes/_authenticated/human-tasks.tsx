import { createFileRoute } from '@tanstack/react-router'
import { HumanTasksPage } from '@/features/human-tasks'

export const Route = createFileRoute('/_authenticated/human-tasks')({
  component: HumanTasksPage,
})
