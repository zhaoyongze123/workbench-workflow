import { createFileRoute } from '@tanstack/react-router'
import { CapabilitiesPage } from '@/features/capabilities'

export const Route = createFileRoute('/_authenticated/capabilities')({
  component: CapabilitiesPage,
})
