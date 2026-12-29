import { Module } from '@nestjs/common';
import { ExecutionsModule } from '../executions/executions.module.js';
import { WorkbenchModule } from '../integrations/workbench/workbench.module.js';
import { TriggersModule } from '../triggers/triggers.module.js';
import { WorkflowsModule } from '../workflows/workflows.module.js';
import { AxIdempotencyService } from './ax-idempotency.service.js';
import { AxQueryService } from './ax-query.service.js';
import { AxWorkflowController } from './ax-workflow.controller.js';
import { AxWorkflowService } from './ax-workflow.service.js';

@Module({
  imports: [WorkbenchModule, WorkflowsModule, TriggersModule, ExecutionsModule],
  controllers: [AxWorkflowController],
  providers: [AxIdempotencyService, AxQueryService, AxWorkflowService],
  exports: [AxWorkflowService],
})
export class AxModule {}
