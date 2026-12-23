import { Module } from '@nestjs/common';
import { ConductorModule } from '../integrations/conductor/conductor.module.js';
import { WorkflowsController } from './workflows.controller.js';
import { WorkflowsService } from './workflows.service.js';

// 工作流业务元数据与生命周期：草稿、编译发布、版本快照
@Module({
  imports: [ConductorModule],
  controllers: [WorkflowsController],
  providers: [WorkflowsService],
  exports: [WorkflowsService],
})
export class WorkflowsModule {}
