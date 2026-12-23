import { Link } from '@tanstack/react-router'
import { Settings } from 'lucide-react'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'

/** 顶栏本地工作台入口：移除示例账号、计费与退出登录等演示菜单 */
export function ProfileDropdown() {
  return (
    <Button variant='ghost' size='icon' className='rounded-full' asChild>
      <Link to='/settings/appearance' aria-label='打开设置'>
        <Avatar className='h-8 w-8'>
          <AvatarFallback>WW</AvatarFallback>
        </Avatar>
        <Settings className='sr-only' />
      </Link>
    </Button>
  )
}
