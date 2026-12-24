import {
  Activity,
  Boxes,
  LayoutDashboard,
  Monitor,
  Palette,
  Settings,
  UserCheck,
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
        {
          title: '人工协同',
          url: '/human-tasks',
          icon: UserCheck,
        },
      ],
    },
    {
      title: '集成与复用',
      items: [
        {
          title: '能力开放与分享',
          url: '/capabilities',
          icon: Boxes,
        },
      ],
    },
    {
      title: '系统',
      items: [
        {
          title: '设置',
          icon: Settings,
          items: [
            {
              title: '外观',
              url: '/settings/appearance',
              icon: Palette,
            },
            {
              title: '显示',
              url: '/settings/display',
              icon: Monitor,
            },
          ],
        },
      ],
    },
  ],
}
