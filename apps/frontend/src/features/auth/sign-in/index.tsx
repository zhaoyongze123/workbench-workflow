import { Link, useSearch } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { AuthLayout } from '../auth-layout'

export function SignIn() {
  const { redirect } = useSearch({ from: '/(auth)/sign-in' })

  return (
    <AuthLayout>
      <Card className='max-w-sm gap-4'>
        <CardHeader>
          <CardTitle className='text-lg tracking-tight'>
            需要 Workbench 登录态
          </CardTitle>
          <CardDescription>
            当前会话已过期或未携带 Workbench SSO 身份凭证，请从 Workbench
            工作台重新进入。
          </CardDescription>
        </CardHeader>
        <CardContent className='flex gap-2'>
          <Button asChild className='w-full'>
            <Link to={redirect || '/'}>重试进入工作台</Link>
          </Button>
        </CardContent>
      </Card>
    </AuthLayout>
  )
}
