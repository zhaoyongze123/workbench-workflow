import { Button } from '@/components/ui/button'

export function MaintenanceError() {
  return (
    <div className='h-svh'>
      <div className='m-auto flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center'>
        <h1 className='text-[6rem] leading-tight font-bold tabular-nums'>
          503
        </h1>
        <span className='text-base font-medium'>服务维护中</span>
        <p className='text-sm text-muted-foreground'>
          系统正在维护升级，请稍后再试。
        </p>
        <div className='mt-6 flex gap-3'>
          <Button variant='outline' onClick={() => window.location.reload()}>
            刷新页面
          </Button>
        </div>
      </div>
    </div>
  )
}
