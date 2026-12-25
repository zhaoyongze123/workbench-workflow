import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  WorkbenchAuthGuard,
  type WorkbenchAuthenticatedRequest,
} from '../integrations/workbench/workbench-auth.guard.js';
import { DashboardService } from './dashboard.service.js';

@ApiTags('dashboard')
@UseGuards(WorkbenchAuthGuard)
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get()
  @ApiOperation({ summary: '工作台真实统计概览（工作流、运行、人工任务、触发器、能力）' })
  getSummary(@Req() req: WorkbenchAuthenticatedRequest) {
    return this.dashboard.getSummary(req.workbenchUser);
  }
}
