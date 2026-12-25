import { Module } from '@nestjs/common';
import { ConductorModule } from '../integrations/conductor/conductor.module.js';
import { WorkbenchModule } from '../integrations/workbench/workbench.module.js';
import { WorkflowsModule } from '../workflows/workflows.module.js';
import { ExecutionControlService } from './execution-control.service.js';
import { ExecutionHumanTasksService } from './execution-human-tasks.service.js';
import { ExecutionProjectionService } from './execution-projection.service.js';
import { ExecutionSessionService } from './execution-session.service.js';
import { ExecutionsController } from './executions.controller.js';
import { ExecutionsService } from './executions.service.js';

// 执行投影与运行控制：业务 Run 元数据落库，执行详情实时读取 Conductor
@Module({
  imports: [ConductorModule, WorkbenchModule, WorkflowsModule],
  controllers: [ExecutionsController],
  providers: [
    ExecutionProjectionService,
    ExecutionHumanTasksService,
    ExecutionControlService,
    ExecutionSessionService,
    ExecutionsService,
  ],
  exports: [
    ExecutionProjectionService,
    ExecutionHumanTasksService,
    ExecutionControlService,
    ExecutionSessionService,
    ExecutionsService,
  ],
})
export class ExecutionsModule {}
