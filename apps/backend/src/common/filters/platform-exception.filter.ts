import {
  type ArgumentsHost,
  Catch,
  HttpException,
  Logger,
} from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import type { Response } from 'express';
import { classifyPlatformError } from '../../integrations/workbench/platform-error.js';

/**
 * 全局异常过滤器：
 * - NestJS HttpException 交由父类原生处理，保留精确状态码与业务错误结构；
 * - Workbench 平台异常（含 SDK 异常、能力未开放、原生 fetch 网络异常与超时）统一脱敏返回，
 *   绝不向客户端泄露底层堆栈、内部 URL、Token 或原始响应体。
 */
@Catch()
export class PlatformExceptionFilter extends BaseExceptionFilter {
  private readonly logger = new Logger(PlatformExceptionFilter.name);

  constructor(adapterHost: HttpAdapterHost) {
    super(adapterHost.httpAdapter);
  }

  override catch(exception: unknown, host: ArgumentsHost): void {
    if (exception instanceof HttpException) {
      super.catch(exception, host);
      return;
    }

    const classified = classifyPlatformError(exception);
    if (!classified) {
      super.catch(exception, host);
      return;
    }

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
