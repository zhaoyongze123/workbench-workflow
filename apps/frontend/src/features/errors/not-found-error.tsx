import { useNavigate, useRouter } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'

export function NotFoundError() {
  const navigate = useNavigate()
  const { history } = useRouter()
  return (
    <div className='h-svh'>
      <div className='m-auto flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center'>
        <h1 className='text-[6rem] leading-tight font-bold tabular-nums'>
          404
        </h1>
        <span className='text-base font-medium'>页面不存在</span>
        <p className='text-sm text-muted-foreground'>
          你访问的地址可能已被移除或输入有误。
        </p>
        <div className='mt-6 flex gap-3'>
          <Button variant='outline' onClick={() => history.go(-1)}>
            返回上一页
          </Button>
          <Button onClick={() => navigate({ to: '/' })}>回到概览</Button>
        </div>
      </div>
    </div>
  )
}
