import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_authenticated/human-tasks')({
  beforeLoad: () => {
    throw redirect({ to: '/executions' })
  },
})
