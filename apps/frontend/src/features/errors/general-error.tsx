import { useNavigate, useRouter } from '@tanstack/react-router'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'

type GeneralErrorProps = React.HTMLAttributes<HTMLDivElement> & {
  minimal?: boolean
}

export function GeneralError({
  className,
  minimal = false,
}: GeneralErrorProps) {
  const navigate = useNavigate()
  const { history } = useRouter()
  return (
    <div className={cn('h-svh w-full', className)}>
      <div className='m-auto flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center'>
        {!minimal && (
          <h1 className='text-[6rem] leading-tight font-bold tabular-nums'>
            500
          </h1>
        )}
        <span className='text-base font-medium'>页面暂时遇到异常</span>
        <p className='text-sm text-muted-foreground'>
          请稍后重试，或刷新页面恢复。
        </p>
        {!minimal && (
          <div className='mt-6 flex flex-wrap justify-center gap-3'>
            <Button variant='outline' onClick={() => history.go(-1)}>
              返回上一页
            </Button>
            <Button
              variant='outline'
              onClick={() => window.location.reload()}
            >
              刷新页面
            </Button>
            <Button onClick={() => navigate({ to: '/' })}>回到概览</Button>
          </div>
        )}
      </div>
    </div>
  )
}
