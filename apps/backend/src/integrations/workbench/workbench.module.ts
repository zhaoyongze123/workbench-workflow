import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DiscoveryModule, DiscoveryService, Reflector } from '@nestjs/core';
import { WorkbenchClient } from '@basilos-ai/workbench-sdk';
import { WorkbenchRegistry } from '@basilos-ai/workbench-sdk/nestjs';
import { DeepSeekAgentAdapter } from './deepseek.adapter.js';
import { EventReceiverController } from './event-receiver.controller.js';
import { PlatformEventsService } from './platform-events.service.js';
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
 * - WorkbenchClient：全进程唯一单例，供 WorkbenchSdkBridge 与官方 @ExposeApi / WorkbenchGuard 共用；
 * - WORKBENCH_PLATFORM_PORT：统一提供 SSO 身份识别、网关鉴权、用户同步、应用 Token、Open API、离线委托与站内信；
 * - WORKBENCH_PORT：默认使用 Workbench 平台官方 SDK；仅在显式配置 AGENT_PROVIDER=deepseek 时启用本地 LLM 闭环验证。
 */
@Global()
@Module({
  imports: [DiscoveryModule],
  controllers: [WorkbenchController, EventReceiverController],
  providers: [
    {
      provide: WorkbenchClient,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const rawOrigin = (config.get<string>('WORKBENCH_ORIGIN') ?? '').trim();
        const url = rawOrigin ? new URL(rawOrigin).origin : 'https://workbench.local';
        const parsed = new URL(url);
        const allowInsecureLocalhost =
          parsed.protocol === 'http:' &&
          (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
        const clientId = (
          config.get<string>('WORKBENCH_CLIENT_ID') ??
          config.get<string>('WORKBENCH_APP_ID') ??
          ''
        ).trim();
        const clientSecret = (
          config.get<string>('WORKBENCH_CLIENT_SECRET') ??
          config.get<string>('WORKBENCH_APP_SECRET') ??
          ''
        ).trim();
        const apiAudience = (
          config.get<string>('WORKBENCH_API_AUDIENCE') ??
          config.get<string>('WORKBENCH_AUDIENCE') ??
          ''
        ).trim();
        const timeoutMsRaw = Number(
          config.get<string>('WORKBENCH_TIMEOUT_MS') ?? '15000',
        );
        return new WorkbenchClient({
          url,
          ...(apiAudience ? { audience: apiAudience } : {}),
          ...(clientId && clientSecret
            ? { credentials: { clientId, clientSecret } }
            : {}),
          publicPaths: ['/api/public/artifacts/**'],
          timeoutMs:
            Number.isFinite(timeoutMsRaw) && timeoutMsRaw > 0
              ? timeoutMsRaw
              : 15000,
          allowInsecureLocalhost,
        });
      },
    },
    {
      provide: WorkbenchRegistry,
      inject: [DiscoveryService, Reflector, WorkbenchClient],
      useFactory: (
        discovery: DiscoveryService,
        reflector: Reflector,
        client: WorkbenchClient,
      ) =>
        new WorkbenchRegistry(discovery, reflector, client, {
          url: 'https://workbench.local',
          globalPrefix: 'api',
          contractOnly: true,
        }),
    },
    WorkbenchSdkBridge,
    PlatformEventsService,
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
        const provider = (config.get<string>('AGENT_PROVIDER') ?? '')
          .trim()
          .toLowerCase();
        return provider === 'deepseek' ? deepseek : platform;
      },
    },
  ],
  exports: [
    WorkbenchClient,
    WorkbenchRegistry,
    WORKBENCH_PORT,
    WORKBENCH_PLATFORM_PORT,
    {
      provide: WorkbenchRegistry,
      inject: [DiscoveryService, Reflector, WorkbenchClient],
      useFactory: (
        discovery: DiscoveryService,
        reflector: Reflector,
        client: WorkbenchClient,
      ) =>
        new WorkbenchRegistry(discovery, reflector, client, {
          url: 'https://workbench.local',
          globalPrefix: 'api',
          contractOnly: true,
        }),
    },
    WorkbenchSdkBridge,
    PlatformEventsService,
    WorkbenchAuthGuard,
    WorkbenchOpenApiGuard,
  ],
})
export class WorkbenchModule {}
