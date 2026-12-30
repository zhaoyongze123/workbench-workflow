import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiExcludeEndpoint } from '@nestjs/swagger';
import { EVENT_ACK } from '@basilos-ai/workbench-sdk';
import { WorkbenchPublic } from '@basilos-ai/workbench-sdk/nestjs';
import type { Response } from 'express';
import { PlatformEventsService } from './platform-events.service.js';

@Controller()
export class EventReceiverController {
  private readonly logger = new Logger(EventReceiverController.name);

  constructor(private readonly platformEvents: PlatformEventsService) {}

  @Post('_workbench/events')
  @HttpCode(HttpStatus.NO_CONTENT)
  @WorkbenchPublic()
  @ApiExcludeEndpoint()
  async receive(
    @Body() body: { ticket?: unknown } | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    try {
      const ack = await this.platformEvents.handleIncomingTicket(body?.ticket);
      res.setHeader(EVENT_ACK, ack);
    } catch (error) {
      this.logger.warn(
        `处理 Workbench 事件投递失败: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw new ServiceUnavailableException();
    }
  }
}
