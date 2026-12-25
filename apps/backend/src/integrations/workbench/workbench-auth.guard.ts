import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  WORKBENCH_PLATFORM_PORT,
  type WorkbenchPlatformPort,
  type WorkbenchUserIdentity,
} from './workbench.port.js';
import { WorkbenchSdkBridge } from './workbench-sdk.bridge.js';

export interface WorkbenchAuthenticatedRequest extends Request {
  workbenchUser?: WorkbenchUserIdentity;
}

/**
 * Workbench 网关 / SSO 身份鉴权守卫（默认 fail-closed）：
 * - 携带有效网关签名、官方浏览器网关头或 SSO Bearer 令牌时，将验证后的用户挂载到 req.workbenchUser；
 * - 未通过鉴权时默认返回 401；仅在非 production 环境显式配置 WORKBENCH_DEV_AUTH_BYPASS=true 时允许本地开发放行。
 */
@Injectable()
export class WorkbenchAuthGuard implements CanActivate {
  constructor(
    @Inject(WORKBENCH_PLATFORM_PORT)
    private readonly platform: WorkbenchPlatformPort,
    private readonly sdkBridge: WorkbenchSdkBridge,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context
      .switchToHttp()
      .getRequest<WorkbenchAuthenticatedRequest>();
    const identity = await this.platform.authenticateRequest(req.headers);
    if (identity) {
      req.workbenchUser = identity;
      return true;
    }
    if (this.sdkBridge.isDevAuthBypassEnabled) {
      return true;
    }
    throw new UnauthorizedException({
      code: 'WORKBENCH_AUTH_REQUIRED',
      message: '需要有效的 Workbench SSO 或网关身份令牌才能访问该接口',
    });
  }
}
