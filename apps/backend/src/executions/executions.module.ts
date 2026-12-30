import { Module } from '@nestjs/common';
import { ArtifactsModule } from '../artifacts/artifacts.module.js';
import { ConductorModule } from '../integrations/conductor/conductor.module.js';
import { WorkbenchModule } from '../integrations/workbench/workbench.module.js';
import { WorkflowsModule } from '../workflows/workflows.module.js';
import { AgentInterventionsService } from './agent-interventions.service.js';
import { ExecutionControlService } from './execution-control.service.js';
import { ExecutionHumanTasksService } from './execution-human-tasks.service.js';
import { ExecutionProjectionService } from './execution-projection.service.js';
import { ExecutionSessionService } from './execution-session.service.js';
import {
  ExecutionsController,
  InboxActionsController,
  OpenExecutionsController,
} from './executions.controller.js';
import { ExecutionsService } from './executions.service.js';
import { WorkflowNotificationsService } from './workflow-notifications.service.js';

// 执行投影与运行控制：业务 Run 元数据落库，执行详情实时读取 Conductor
@Module({
  imports: [ArtifactsModule, ConductorModule, WorkbenchModule, WorkflowsModule],
  controllers: [
    ExecutionsController,
    InboxActionsController,
    OpenExecutionsController,
  ],
  providers: [
    ExecutionProjectionService,
    ExecutionHumanTasksService,
    ExecutionControlService,
    ExecutionSessionService,
    ExecutionsService,
    WorkflowNotificationsService,
    AgentInterventionsService,
  ],
  exports: [
    ExecutionProjectionService,
    ExecutionHumanTasksService,
    ExecutionControlService,
    ExecutionSessionService,
    ExecutionsService,
    WorkflowNotificationsService,
    AgentInterventionsService,
  ],
})
export class ExecutionsModule {}
