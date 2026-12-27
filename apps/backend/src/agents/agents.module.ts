import { Module } from '@nestjs/common';
import { WorkbenchModule } from '../integrations/workbench/workbench.module.js';
import { AgentsController } from './agents.controller.js';
import { AgentReferencesService } from './agent-references.service.js';

@Module({
  controllers: [AgentsController],
  imports: [WorkbenchModule],
  providers: [AgentReferencesService],
})
export class AgentsModule {}
