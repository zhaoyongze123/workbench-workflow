import { Module } from '@nestjs/common';
import { ConductorAdapter } from './conductor.adapter.js';

@Module({
  providers: [ConductorAdapter],
  exports: [ConductorAdapter],
})
export class ConductorModule {}
