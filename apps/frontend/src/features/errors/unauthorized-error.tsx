import { useNavigate, useRouter } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'

export function UnauthorisedError() {
  const navigate = useNavigate()
  const { history } = useRouter()
  return (
    <div className='h-svh'>
      <div className='m-auto flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center'>
        <h1 className='text-[6rem] leading-tight font-bold tabular-nums'>
          401
        </h1>
        <span className='text-base font-medium'>需要登录访问</span>
        <p className='text-sm text-muted-foreground'>
          当前登录态已失效，请重新登录或从工作台重新进入。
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
