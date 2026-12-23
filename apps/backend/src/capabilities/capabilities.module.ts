import { Module } from '@nestjs/common';
import { ExecutionsModule } from '../executions/executions.module.js';
import { WorkflowsModule } from '../workflows/workflows.module.js';
import { CapabilitiesController } from './capabilities.controller.js';
import { CapabilitiesService } from './capabilities.service.js';

// 分享快照与能力开放：固定发布版本定义、导入与版本兼容校验
@Module({
  imports: [WorkflowsModule, ExecutionsModule],
  controllers: [CapabilitiesController],
  providers: [CapabilitiesService],
  exports: [CapabilitiesService],
})
export class CapabilitiesModule {}
