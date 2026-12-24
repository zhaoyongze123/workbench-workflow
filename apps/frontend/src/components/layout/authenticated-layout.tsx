import { Outlet } from '@tanstack/react-router'
import { getCookie } from '@/lib/cookies'
import { cn } from '@/lib/utils'
import { LayoutProvider } from '@/context/layout-provider'
import { SearchProvider } from '@/context/search-provider'
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar'
import { AppHeader } from '@/components/layout/app-header'
import { AppSidebar } from '@/components/layout/app-sidebar'
import { SkipToMain } from '@/components/skip-to-main'

type AuthenticatedLayoutProps = {
  children?: React.ReactNode
  /** 允许特定全屏工作区（如画布编辑器）默认将侧栏收窄为图标栏 */
  defaultSidebarOpen?: boolean
  /** 隐藏默认 AppHeader，由子页面自带同规格 Header（含 SidebarTrigger 与 Breadcrumb） */
  hideHeader?: boolean
  /** 锁定视口高度，适配画布类全屏应用 */
  fixedViewport?: boolean
}

export function AuthenticatedLayout({
  children,
  defaultSidebarOpen,
  hideHeader = false,
  fixedViewport = false,
}: AuthenticatedLayoutProps) {
  const initialOpen =
    defaultSidebarOpen ?? getCookie('sidebar_state') !== 'false'

  return (
    <SearchProvider>
      <LayoutProvider>
        <SidebarProvider defaultOpen={initialOpen}>
          <SkipToMain />
          <AppSidebar />
          <SidebarInset
            className={cn(
              '@container/content',
              fixedViewport
                ? 'h-svh overflow-hidden peer-data-[variant=inset]:h-[calc(100svh-(var(--spacing)*4))]'
                : 'has-data-[layout=fixed]:h-svh peer-data-[variant=inset]:has-data-[layout=fixed]:h-[calc(100svh-(var(--spacing)*4))]'
            )}
          >
            {!hideHeader && <AppHeader />}
            {children ?? <Outlet />}
          </SidebarInset>
        </SidebarProvider>
      </LayoutProvider>
    </SearchProvider>
  )
}
