import { createFileRoute, redirect } from '@tanstack/react-router'

/**
 * 触发器已收敛为工作流开始节点上的配置，不再作为独立页面。
 * 保留该路由仅用于兼容旧链接：进入工作流列表后选择流程，在开始节点配置触发方式。
 */
export const Route = createFileRoute('/_authenticated/triggers')({
  beforeLoad: () => {
    throw redirect({ to: '/workflows' })
  },
})
