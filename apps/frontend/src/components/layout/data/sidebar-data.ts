import {
  Activity,
  LayoutDashboard,
  Workflow,
} from 'lucide-react'
import { type SidebarData } from '../types'

export const sidebarData: SidebarData = {
  user: {
    name: '本地工作台',
    email: 'Workbench Workflow',
    avatar: '',
  },
  teams: [
    {
      name: 'Workbench Workflow',
      logo: Workflow,
      plan: 'Agent 协作编排',
    },
  ],
  navGroups: [
    {
      title: '工作台',
      items: [
        {
          title: '概览',
          url: '/',
          icon: LayoutDashboard,
        },
        {
          title: '流程中心',
          url: '/workflows',
          icon: Workflow,
        },
        {
          title: '执行中心',
          url: '/executions',
          icon: Activity,
        },
      ],
    },
  ],
}
