import { Module } from '@nestjs/common';
import { WorkbenchAdapter } from './workbench.adapter.js';
import { WORKBENCH_PORT } from './workbench.port.js';

@Module({
  providers: [
    {
      provide: WORKBENCH_PORT,
      useClass: WorkbenchAdapter,
    },
  ],
  exports: [WORKBENCH_PORT],
})
export class WorkbenchModule {}
