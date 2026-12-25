import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Settings } from 'lucide-react'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar'
import { apiRequest } from '@/lib/api-client'

type NavUserProps = {
  user: {
    name: string
    email: string
    avatar: string
  }
}

interface WorkbenchMeResponse {
  identity?: {
    userId: string
    username: string
    displayName?: string
    email?: string
  }
}

/** 工作台身份入口：优先读取真实 Workbench SSO 身份，未登录时不伪造账号与登录态 */
export function NavUser({ user }: NavUserProps) {
  const meQuery = useQuery({
    queryKey: ['workbench-me'],
    queryFn: () => apiRequest<WorkbenchMeResponse>('/api/workbench/me'),
    retry: false,
    staleTime: 60_000,
  })

  const identity = meQuery.data?.identity
  const displayName = identity
    ? identity.displayName || identity.username
    : 'Workbench SSO'
  const subtitle = identity
    ? identity.email || `@${identity.username}`
    : user.email || '未登录状态'
  const initials = (displayName.slice(0, 2) || 'WW').toUpperCase()

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton size='lg' asChild>
          <Link to='/settings/appearance'>
            <Avatar className='h-8 w-8 rounded-lg'>
              <AvatarFallback className='rounded-lg'>{initials}</AvatarFallback>
            </Avatar>
            <div className='grid flex-1 text-start text-sm leading-tight'>
              <span className='truncate font-semibold'>{displayName}</span>
              <span className='text-muted-foreground truncate text-xs'>
                {subtitle}
              </span>
            </div>
            <Settings className='ms-auto size-4' />
          </Link>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
