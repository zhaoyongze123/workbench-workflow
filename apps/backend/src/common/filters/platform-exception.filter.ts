import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  Logger,
} from '@nestjs/common';
import { WorkbenchError } from '@basilos-ai/workbench-sdk';
import type { Response } from 'express';
import {
  PlatformIntegrationError,
  classifyPlatformError,
} from '../../integrations/workbench/platform-error.js';
import { UnsupportedCapabilityError } from '../../integrations/workbench/workbench.port.js';

/**
 * 统一捕获并脱敏 Workbench 平台集成异常：
 * 绝不向客户端泄露底层堆栈、内部 URL、Token 或原始响应体。
 */
@Catch(PlatformIntegrationError, WorkbenchError, UnsupportedCapabilityError)
export class PlatformExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(PlatformExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const classified = classifyPlatformError(exception);
    if (!classified) return;

    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    this.logger.warn(
      `平台调用异常 code=${classified.code} status=${classified.httpStatus} retryable=${classified.retryable}`,
    );

    response.status(classified.httpStatus).json({
      code: classified.code,
      message: classified.message,
      retryable: classified.retryable,
      actionHint: classified.actionHint,
    });
  }
}
