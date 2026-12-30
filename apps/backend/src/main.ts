import { Logger, LoggerModule } from 'nestjs-pino';
import { RequestMethod } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { WorkbenchRegistry } from '@basilos-ai/workbench-sdk/nestjs';
import { AppModule } from './app.module.js';
import { WorkbenchController } from './integrations/workbench/workbench.controller.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });

  app.useLogger(app.get(Logger));
  app.setGlobalPrefix('api', {
    exclude: [{ path: '_workbench/events', method: RequestMethod.POST }],
  });
  app.enableShutdownHooks();

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Workbench Workflow API')
    .setDescription('Workbench Agent 协作编排 APP 业务集成层')
    .setVersion('0.0.0')
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  WorkbenchController.setOpenApiDocument(
    document as unknown as Parameters<WorkbenchRegistry['openApi']>[0],
  );
  SwaggerModule.setup('docs', app, document);

  await app.listen(process.env.PORT ?? 3000, '0.0.0.0');
}

await bootstrap();
