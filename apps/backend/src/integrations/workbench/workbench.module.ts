import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DeepSeekAgentAdapter } from './deepseek.adapter.js';
import { WorkbenchPlatformAdapter } from './workbench-platform.adapter.js';
import { WORKBENCH_PORT, type WorkbenchPort } from './workbench.port.js';

/**
 * 适配器选择：默认使用 Workbench 平台入口 A；
 * 仅在显式配置 AGENT_PROVIDER=deepseek 时使用本地真实 LLM 提供方做闭环验证，不做静默降级。
 */
@Module({
  providers: [
    WorkbenchPlatformAdapter,
    DeepSeekAgentAdapter,
    {
      provide: WORKBENCH_PORT,
      inject: [ConfigService, WorkbenchPlatformAdapter, DeepSeekAgentAdapter],
      useFactory: (
        config: ConfigService,
        platform: WorkbenchPlatformAdapter,
        deepseek: DeepSeekAgentAdapter,
      ): WorkbenchPort => {
        const provider = (config.get<string>('AGENT_PROVIDER') ?? '').trim().toLowerCase();
        return provider === 'deepseek' ? deepseek : platform;
      },
    },
  ],
  exports: [WORKBENCH_PORT],
})
export class WorkbenchModule {}
