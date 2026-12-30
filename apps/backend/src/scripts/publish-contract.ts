import {
  DiscoveryService,
  ModulesContainer,
  NestFactory,
  Reflector,
} from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { WorkbenchClient } from '@basilos-ai/workbench-sdk';
import { WorkbenchRegistry } from '@basilos-ai/workbench-sdk/nestjs';
import { AppModule } from '../app.module.js';
import { DECLARATIVE_EVENT_SUBSCRIPTIONS } from '../integrations/workbench/platform-events.service.js';

function parseArgs(argv: string[]): { dryRun: boolean } {
  return { dryRun: argv.includes('--dry-run') };
}

async function main(): Promise<void> {
  const { dryRun } = parseArgs(process.argv.slice(2));
  const origin = (process.env.WORKBENCH_ORIGIN ?? '').trim();
  const clientId = (
    process.env.WORKBENCH_CLIENT_ID ??
    process.env.WORKBENCH_APP_ID ??
    ''
  ).trim();
  const clientSecret = (
    process.env.WORKBENCH_CLIENT_SECRET ??
    process.env.WORKBENCH_APP_SECRET ??
    ''
  ).trim();
  const apiAudience = (
    process.env.WORKBENCH_API_AUDIENCE ??
    process.env.WORKBENCH_AUDIENCE ??
    ''
  ).trim();
  const version = (process.env.CONTRACT_VERSION ?? '0.1.0').trim();
  const previousRevisionRaw = (
    process.env.CONTRACT_PREVIOUS_REVISION ?? ''
  ).trim();
  const previousRevision = previousRevisionRaw || null;

  if (!dryRun && (!origin || !clientId || !clientSecret)) {
    throw new Error(
      '发布 OpenAPI 契约需要配置 WORKBENCH_ORIGIN、WORKBENCH_CLIENT_ID 与 WORKBENCH_CLIENT_SECRET（本地预览可传 --dry-run）',
    );
  }

  // 脚本执行期间关闭 Worker 轮询，避免无意义拉取 Conductor 任务
  process.env.WORKER_ENABLED = 'false';

  const app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn'],
  });
  app.setGlobalPrefix('api');
  await app.init();

  try {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Workbench Workflow API')
      .setDescription('Workbench Agent 协作编排 APP 业务集成层')
      .setVersion(version)
      .build();
    const swaggerDocument = SwaggerModule.createDocument(app, swaggerConfig);

    const clientUrl = origin || 'https://workbench.local';
    const parsedUrl = new URL(clientUrl);
    const allowInsecureLocalhost =
      parsedUrl.protocol === 'http:' &&
      (parsedUrl.hostname === 'localhost' ||
        parsedUrl.hostname === '127.0.0.1');

    const client = new WorkbenchClient({
      url: clientUrl,
      ...(apiAudience ? { audience: apiAudience } : {}),
      ...(clientId && clientSecret
        ? { credentials: { clientId, clientSecret } }
        : {}),
      publicPaths: ['/api/public/artifacts/**'],
      allowInsecureLocalhost,
    });

    const discovery = app.get(DiscoveryService);
    const reflector = app.get(Reflector);
    const modules = app.get(ModulesContainer);
    const registry = new WorkbenchRegistry(
      discovery as unknown as ConstructorParameters<typeof WorkbenchRegistry>[0],
      reflector as unknown as ConstructorParameters<typeof WorkbenchRegistry>[1],
      client,
      {
        url: clientUrl,
        globalPrefix: 'api',
        contractOnly: true,
      },
      modules.applicationId,
    );
    await registry.onApplicationBootstrap();

    const contract = {
      ...registry.openApi(swaggerDocument),
      'x-workbench-event-receiver': { protocolVersion: 1 as const },
      'x-workbench-subscriptions': [...DECLARATIVE_EVENT_SUBSCRIPTIONS],
    };
    const pathCount = Object.keys(contract.paths).length;
    const scopes = contract['x-workbench-scopes'].map((s) => s.code);

    if (dryRun) {
      console.log(
        JSON.stringify(
          {
            dryRun: true,
            version,
            previousRevision,
            pathCount,
            scopes,
            eventReceiver: contract['x-workbench-event-receiver'],
            subscriptions: contract['x-workbench-subscriptions'],
            paths: Object.keys(contract.paths),
          },
          null,
          2,
        ),
      );
      return;
    }

    const revision = await client.publishContract(
      contract,
      version,
      previousRevision,
    );
    console.log(
      `[sdk:publish-contract] published version=${version} revision=${revision} paths=${pathCount}`,
    );
  } finally {
    await app.close();
  }
}

await main();
