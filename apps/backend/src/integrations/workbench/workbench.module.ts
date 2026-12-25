import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DiscoveryModule } from '@nestjs/core';
import { DeepSeekAgentAdapter } from './deepseek.adapter.js';
import { WorkbenchAuthGuard } from './workbench-auth.guard.js';
import { WorkbenchController } from './workbench.controller.js';
import { WorkbenchOpenApiGuard } from './workbench-openapi.guard.js';
import { WorkbenchPlatformAdapter } from './workbench-platform.adapter.js';
import { WorkbenchSdkBridge } from './workbench-sdk.bridge.js';
import {
  WORKBENCH_PLATFORM_PORT,
  WORKBENCH_PORT,
  type WorkbenchPort,
} from './workbench.port.js';

/**
 * Workbench 统一集成模块：
 * - WORKBENCH_PLATFORM_PORT：统一提供 SSO 身份识别、网关鉴权、用户同步、应用 Token、Open API 声明与能力调用；
 * - WORKBENCH_PORT：默认使用 Workbench 平台入口 A；仅在显式配置 AGENT_PROVIDER=deepseek 时启用本地 LLM 闭环验证。
 */
@Global()
@Module({
  imports: [DiscoveryModule],
  controllers: [WorkbenchController],
  providers: [
    WorkbenchSdkBridge,
    WorkbenchAuthGuard,
    WorkbenchOpenApiGuard,
    WorkbenchPlatformAdapter,
    DeepSeekAgentAdapter,
    {
      provide: WORKBENCH_PLATFORM_PORT,
      useExisting: WorkbenchSdkBridge,
    },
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
  exports: [
    WORKBENCH_PORT,
    WORKBENCH_PLATFORM_PORT,
    WorkbenchSdkBridge,
    WorkbenchAuthGuard,
    WorkbenchOpenApiGuard,
  ],
})
export class WorkbenchModule {}
