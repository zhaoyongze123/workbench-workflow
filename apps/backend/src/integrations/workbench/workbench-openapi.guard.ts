import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Actor, IdentityMode } from '@basilos-ai/workbench-sdk';
import type { Request } from 'express';
import { WorkbenchSdkBridge } from './workbench-sdk.bridge.js';

export interface WorkbenchOpenApiRequest extends Request {
  workbenchActor?: Actor;
}

/**
 * Open API / 平台集成回调守卫：
 * 读取控制器方法上的 @WorkbenchScope 与 @WorkbenchIdentities 元数据，
 * 调用官方 SDK verifyGatewayRequest 校验调用方身份与 Scope，默认 fail-closed。
 */
@Injectable()
export class WorkbenchOpenApiGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sdkBridge: WorkbenchSdkBridge,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const handler = context.getHandler();
    const req = context
      .switchToHttp()
      .getRequest<WorkbenchOpenApiRequest>();

    const scopeMeta = this.reflector.getAllAndOverride<{
      code?: string;
      id?: string;
    }>('workbench:sdk:scope', [handler, context.getClass()]) ??
      this.reflector.getAllAndOverride<{ code?: string; id?: string }>(
        'workbench:scope',
        [handler, context.getClass()],
      );
    const identities = this.reflector.getAllAndOverride<IdentityMode[]>(
      'workbench:sdk:identities',
      [handler, context.getClass()],
    ) ??
      this.reflector.getAllAndOverride<IdentityMode[]>(
        'workbench:identities',
        [handler, context.getClass()],
      ) ?? ['application'];
    const scope = scopeMeta?.code;
    if (!scope) {
      throw new UnauthorizedException({
        code: 'WORKBENCH_SCOPE_NOT_DECLARED',
        message: '开放接口未声明所需 Scope，拒绝访问',
      });
    }

    const action = scopeMeta?.id || handler.name || req.path;
    const actor = await this.sdkBridge.verifyOpenApiRequest(
      req.headers,
      { scopes: [scope], identities },
      action,
      req.method,
    );
    if (actor) {
      req.workbenchActor = actor;
    }
    return true;
  }
}
