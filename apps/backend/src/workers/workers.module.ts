import { Module } from '@nestjs/common';
import { ConductorModule } from '../integrations/conductor/conductor.module.js';
import { WorkbenchModule } from '../integrations/workbench/workbench.module.js';
import { WorkersService } from './workers.service.js';

// Conductor Worker：接收 workbench_agent 任务，通过 WORKBENCH_PORT 调用真实 Agent 并回传结果
@Module({
  imports: [ConductorModule, WorkbenchModule],
  providers: [WorkersService],
})
export class WorkersModule {}
