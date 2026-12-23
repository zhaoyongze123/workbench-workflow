import { Module } from '@nestjs/common';
import { ConductorModule } from './conductor/conductor.module.js';
import { WorkbenchModule } from './workbench/workbench.module.js';

@Module({
  imports: [ConductorModule, WorkbenchModule],
  exports: [ConductorModule, WorkbenchModule],
})
export class IntegrationsModule {}
