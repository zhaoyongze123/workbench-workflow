import { Module } from '@nestjs/common';
import { ExecutionsModule } from '../executions/executions.module.js';
import { DashboardController } from './dashboard.controller.js';
import { DashboardService } from './dashboard.service.js';

// Dashboard 聚合查询：基于真实工作流、运行与配置记录统计
@Module({
  imports: [ExecutionsModule],
  controllers: [DashboardController],
  providers: [DashboardService],
  exports: [DashboardService],
})
export class DashboardModule {}
