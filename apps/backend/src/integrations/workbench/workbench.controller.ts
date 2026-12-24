import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  WorkbenchAuthGuard,
  type WorkbenchAuthenticatedRequest,
} from './workbench-auth.guard.js';
import {
  WORKBENCH_PLATFORM_PORT,
  type WorkbenchPlatformPort,
} from './workbench.port.js';

const invokeCapabilityBodySchema = z
  .object({
    input: z.record(z.string(), z.unknown()).default({}),
    idempotencyKey: z.string().min(1).max(128).optional(),
  })
  .strict();

@ApiTags('workbench')
@Controller('workbench')
export class WorkbenchController {
  constructor(
    @Inject(WORKBENCH_PLATFORM_PORT)
    private readonly platform: WorkbenchPlatformPort,
  ) {}

  @Get('manifest')
  @ApiOperation({ summary: '获取应用 Open API 与 Scope 声明清单' })
  getManifest() {
    return this.platform.getAppManifest();
  }

  @Get('status')
  @ApiOperation({ summary: '查看 Workbench 平台各项集成能力的真实就绪状态' })
  getCapabilityReadiness() {
    return {
      appId: this.platform.getAppManifest().appId,
      capabilities: this.platform.getCapabilityReadiness(),
    };
  }

  @Get('me')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '获取当前已校验的 Workbench SSO / 网关用户身份' })
  getCurrentUser(@Req() req: WorkbenchAuthenticatedRequest) {
    if (!req.workbenchUser) {
      throw new UnauthorizedException({
        code: 'WORKBENCH_UNAUTHENTICATED',
        message: '当前请求未携带有效的 Workbench 身份凭据',
      });
    }
    return {
      identity: req.workbenchUser,
      synced: this.platform.getSyncedUser(req.workbenchUser.userId),
    };
  }

  @Post('users/sync')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '同步当前已鉴权 Workbench 用户档案' })
  async syncCurrentUser(@Req() req: WorkbenchAuthenticatedRequest) {
    if (!req.workbenchUser) {
      throw new UnauthorizedException({
        code: 'WORKBENCH_UNAUTHENTICATED',
        message: '仅允许同步通过 Workbench SSO 或网关校验的用户',
      });
    }
    return this.platform.syncUser(req.workbenchUser);
  }

  @Get('apps/capabilities')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '发现 Workbench 平台已开放的应用能力' })
  discoverCapabilities(@Query('appKey') appKey?: string) {
    return this.platform.discoverAppCapabilities(appKey?.trim() || undefined);
  }

  @Post('apps/:appKey/capabilities/:capabilityKey/invoke')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '通过应用 Token 通道调用其他 Workbench 应用能力' })
  invokeCapability(
    @Param('appKey') appKey: string,
    @Param('capabilityKey') capabilityKey: string,
    @Body() body: unknown,
  ) {
    const parsed = invokeCapabilityBodySchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_CAPABILITY_INVOKE_PAYLOAD',
        message: '应用能力调用参数格式不合法',
        issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
    }
    return this.platform.invokeAppCapability({
      appKey,
      capabilityKey,
      input: parsed.data.input,
      idempotencyKey: parsed.data.idempotencyKey,
    });
  }
}
