import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import { CommonModule } from './common/common.module.js';
import { DatabaseModule } from './common/database/database.module.js';
import { AgentsModule } from './agents/agents.module.js';
import { CapabilitiesModule } from './capabilities/capabilities.module.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { ExecutionsModule } from './executions/executions.module.js';
import { IntegrationsModule } from './integrations/integrations.module.js';
import { TriggersModule } from './triggers/triggers.module.js';
import { WorkersModule } from './workers/workers.module.js';
import { WorkflowsModule } from './workflows/workflows.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.LOG_LEVEL ?? 'info',
        transport:
          process.env.NODE_ENV === 'production'
            ? undefined
            : {
                target: 'pino-pretty',
                options: { singleLine: true },
              },
      },
    }),
    DatabaseModule,
    CommonModule,
    IntegrationsModule,
    WorkflowsModule,
    AgentsModule,
    ExecutionsModule,
    TriggersModule,
    CapabilitiesModule,
    DashboardModule,
    WorkersModule,
  ],
})
export class AppModule {}
