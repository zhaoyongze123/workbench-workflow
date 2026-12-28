import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bell, Check, ChevronsUpDown, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { InfoTooltip } from '@/components/info-tooltip'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { Field, FieldLabel } from '@/components/ui/field'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { apiRequest } from '@/lib/api-client'
import { presentApiError } from '@/lib/error-presenter'
import { cn } from '@/lib/utils'

interface FailureNotificationConfig {
  enabled: boolean
  completionMode: 'shared' | 'individual'
  recipientUsers: string[]
  recipientRoleIds: string[]
}

interface OrgRole {
  roleId: string
  name: string
}

interface OrgUser {
  userId: string
  displayName: string
  username?: string
}

/**
 * CAP-06 工作流执行失败交互式站内信通知配置：
 * 正式运行失败时向值班角色或指定成员发送带「重新执行」按钮的收件箱卡片。
 */
export function WorkflowNotificationSection({
  workflowId,
}: {
  workflowId: string
}) {
  const queryClient = useQueryClient()
  const [roleOpen, setRoleOpen] = useState(false)
  const [userOpen, setUserOpen] = useState(false)

  const configQuery = useQuery({
    queryKey: ['workflow-notification-config', workflowId],
    queryFn: () =>
      apiRequest<FailureNotificationConfig>(
        `/api/workflows/${encodeURIComponent(workflowId)}/notification-config`
      ),
    retry: false,
    staleTime: 30_000,
  })

  const DEFAULT_CONFIG: FailureNotificationConfig = {
    enabled: false,
    completionMode: 'shared',
    recipientUsers: [],
    recipientRoleIds: [],
  }
  const [editedDraft, setEditedDraft] = useState<FailureNotificationConfig | null>(null)
  const draft = editedDraft ?? configQuery.data ?? DEFAULT_CONFIG

  const rolesQuery = useQuery({
    queryKey: ['workbench-directory-roles'],
    queryFn: async () => {
      try {
        return await apiRequest<OrgRole[]>('/api/workbench/directory/roles')
      } catch {
        return []
      }
    },
    enabled: draft.enabled,
    retry: false,
    staleTime: 60_000,
  })

  const usersQuery = useQuery({
    queryKey: ['workbench-directory-users'],
    queryFn: async () => {
      try {
        const res = await apiRequest<{ items: OrgUser[] }>(
          '/api/workbench/directory/users?limit=50'
        )
        return res.items
      } catch {
        return []
      }
    },
    enabled: draft.enabled,
    retry: false,
    staleTime: 60_000,
  })

  const saveMutation = useMutation({
    mutationFn: (next: FailureNotificationConfig) =>
      apiRequest<FailureNotificationConfig>(
        `/api/workflows/${encodeURIComponent(workflowId)}/notification-config`,
        {
          method: 'PATCH',
          body: JSON.stringify(next),
        }
      ),
    onSuccess: (saved) => {
      setEditedDraft(null)
      void queryClient.setQueryData(
        ['workflow-notification-config', workflowId],
        saved
      )
      toast.success('已保存失败通知配置')
    },
    onError: (err) => {
      toast.error(presentApiError(err).message)
    },
  })

  const roles = rolesQuery.data ?? []
  const users = usersQuery.data ?? []

  const toggleRole = (roleId: string) => {
    setEditedDraft((prev) => {
      const base = prev ?? configQuery.data ?? DEFAULT_CONFIG
      return {
        ...base,
        recipientRoleIds: base.recipientRoleIds.includes(roleId)
          ? base.recipientRoleIds.filter((id) => id !== roleId)
          : [...base.recipientRoleIds, roleId],
      }
    })
  }

  const toggleUser = (userId: string) => {
    setEditedDraft((prev) => {
      const base = prev ?? configQuery.data ?? DEFAULT_CONFIG
      return {
        ...base,
        recipientUsers: base.recipientUsers.includes(userId)
          ? base.recipientUsers.filter((id) => id !== userId)
          : [...base.recipientUsers, userId],
      }
    })
  }

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex items-center justify-between gap-2'>
        <div className='flex items-center gap-1.5'>
          <Bell className='size-3.5 text-muted-foreground' />
          <span className='text-xs font-medium'>失败站内信通知</span>
          <InfoTooltip content='正式运行失败或遇阻塞断点停机时，向 Workbench 与应用内收件箱发送交互式卡片，值班人员解除阻塞后可直接点击「从断点继续」恢复流程。' />
        </div>
        <Switch
          aria-label='启用失败站内信通知'
          checked={draft.enabled}
          onCheckedChange={(enabled) =>
            setEditedDraft((prev) => ({
              ...(prev ?? configQuery.data ?? DEFAULT_CONFIG),
              enabled,
            }))
          }
        />
      </div>

      {draft.enabled && (
        <div className='flex flex-col gap-3 rounded-lg border bg-muted/20 p-3'>
          <Field className='gap-1.5'>
            <FieldLabel className='text-xs'>协作模式</FieldLabel>
            <Select
              onValueChange={(value) =>
                setEditedDraft((prev) => ({
                  ...(prev ?? configQuery.data ?? DEFAULT_CONFIG),
                  completionMode: value as 'shared' | 'individual',
                }))
              }
              value={draft.completionMode}
            >
              <SelectTrigger className='h-8 text-xs'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='shared'>共享处理（一人重试即关闭）</SelectItem>
                <SelectItem value='individual'>独立处理（每人各自确认）</SelectItem>
              </SelectContent>
            </Select>
          </Field>

          <Field className='gap-1.5'>
            <FieldLabel className='text-xs'>通知角色</FieldLabel>
            <Popover onOpenChange={setRoleOpen} open={roleOpen}>
              <PopoverTrigger asChild>
                <Button
                  className='h-8 w-full justify-between text-xs font-normal'
                  type='button'
                  variant='outline'
                >
                  <span className='truncate'>
                    {draft.recipientRoleIds.length > 0
                      ? `已选 ${draft.recipientRoleIds.length} 个角色`
                      : '选择值班角色（可选）'}
                  </span>
                  <ChevronsUpDown className='size-3.5 opacity-50' />
                </Button>
              </PopoverTrigger>
              <PopoverContent align='start' className='w-64 p-0'>
                <Command>
                  <CommandInput placeholder='搜索角色…' />
                  <CommandList>
                    <CommandEmpty>
                      {rolesQuery.isPending ? '加载中…' : '暂无可用角色'}
                    </CommandEmpty>
                    <CommandGroup>
                      {roles.map((role) => {
                        const selected = draft.recipientRoleIds.includes(
                          role.roleId
                        )
                        return (
                          <CommandItem
                            key={role.roleId}
                            onSelect={() => toggleRole(role.roleId)}
                          >
                            <Check
                              className={cn(
                                'mr-2 size-3.5',
                                selected ? 'opacity-100' : 'opacity-0'
                              )}
                            />
                            <span className='truncate'>{role.name}</span>
                          </CommandItem>
                        )
                      })}
                    </CommandGroup>
                  </CommandList>
                </Command>
              </PopoverContent>
            </Popover>
          </Field>

          <Field className='gap-1.5'>
            <FieldLabel className='text-xs'>指定成员</FieldLabel>
            <Popover onOpenChange={setUserOpen} open={userOpen}>
              <PopoverTrigger asChild>
                <Button
                  className='h-8 w-full justify-between text-xs font-normal'
                  type='button'
                  variant='outline'
                >
                  <span className='truncate'>
                    {draft.recipientUsers.length > 0
                      ? `已选 ${draft.recipientUsers.length} 位成员`
                      : '默认通知流程创建者'}
                  </span>
                  <ChevronsUpDown className='size-3.5 opacity-50' />
                </Button>
              </PopoverTrigger>
              <PopoverContent align='start' className='w-64 p-0'>
                <Command>
                  <CommandInput placeholder='搜索成员…' />
                  <CommandList>
                    <CommandEmpty>
                      {usersQuery.isPending ? '加载中…' : '暂无可用成员'}
                    </CommandEmpty>
                    <CommandGroup>
                      {users.map((user) => {
                        const selected = draft.recipientUsers.includes(
                          user.userId
                        )
                        return (
                          <CommandItem
                            key={user.userId}
                            onSelect={() => toggleUser(user.userId)}
                          >
                            <Check
                              className={cn(
                                'mr-2 size-3.5',
                                selected ? 'opacity-100' : 'opacity-0'
                              )}
                            />
                            <span className='truncate'>{user.displayName}</span>
                          </CommandItem>
                        )
                      })}
                    </CommandGroup>
                  </CommandList>
                </Command>
              </PopoverContent>
            </Popover>
            {(draft.recipientRoleIds.length > 0 ||
              draft.recipientUsers.length > 0) && (
              <div className='flex flex-wrap gap-1 pt-1'>
                {draft.recipientRoleIds.map((id) => {
                  const name = roles.find((r) => r.roleId === id)?.name ?? id
                  return (
                    <Badge key={`r-${id}`} variant='secondary'>
                      角色: {name}
                    </Badge>
                  )
                })}
                {draft.recipientUsers.map((id) => {
                  const name =
                    users.find((u) => u.userId === id)?.displayName ?? id
                  return (
                    <Badge key={`u-${id}`} variant='outline'>
                      {name}
                    </Badge>
                  )
                })}
              </div>
            )}
          </Field>
        </div>
      )}

      <Button
        className='w-fit'
        disabled={saveMutation.isPending}
        onClick={() => saveMutation.mutate(draft)}
        size='sm'
        type='button'
        variant='outline'
      >
        {saveMutation.isPending && (
          <Loader2 className='size-3.5 animate-spin' />
        )}
        保存通知设置
      </Button>
    </div>
  )
}
