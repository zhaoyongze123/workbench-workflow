import { Link, useRouterState } from '@tanstack/react-router'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb'
import { Header } from '@/components/layout/header'
import { Search } from '@/components/search'
import { ThemeSwitch } from '@/components/theme-switch'

interface BreadcrumbMeta {
  group: string
  groupTo: string
  page: string
}

function resolveBreadcrumb(pathname: string): BreadcrumbMeta {
  if (pathname === '/' || pathname === '') {
    return { group: '工作台', groupTo: '/', page: '概览' }
  }
  if (pathname.startsWith('/workflows')) {
    return { group: '工作台', groupTo: '/', page: '流程中心' }
  }
  if (pathname.startsWith('/executions')) {
    return { group: '工作台', groupTo: '/', page: '执行中心' }
  }
  if (pathname.startsWith('/human-tasks')) {
    return { group: '工作台', groupTo: '/', page: '人工协同' }
  }
  if (pathname.startsWith('/capabilities')) {
    return { group: '工作台', groupTo: '/', page: '能力开放与分享' }
  }
  if (pathname.startsWith('/settings/display')) {
    return { group: '设置', groupTo: '/settings', page: '显示' }
  }
  if (pathname.startsWith('/settings')) {
    return { group: '设置', groupTo: '/settings', page: '外观' }
  }
  return { group: '工作台', groupTo: '/', page: '概览' }
}

/**
 * 统一应用顶栏：使用官方 shadcn Breadcrumb、SidebarTrigger、命令搜索与主题切换。
 */
export function AppHeader() {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  })
  const crumb = resolveBreadcrumb(pathname)

  return (
    <Header fixed className='border-b bg-background/95 backdrop-blur-sm'>
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem className='hidden sm:inline-flex'>
            <BreadcrumbLink asChild>
              <Link to={crumb.groupTo}>{crumb.group}</Link>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator className='hidden sm:inline-flex' />
          <BreadcrumbItem>
            <BreadcrumbPage>{crumb.page}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <div className='ms-auto flex items-center gap-2'>
        <Search placeholder='搜索或跳转' />
        <ThemeSwitch />
      </div>
    </Header>
  )
}
