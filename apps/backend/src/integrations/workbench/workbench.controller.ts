import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Put,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  WorkbenchIdentities,
  WorkbenchScope,
} from '@basilos-ai/workbench-sdk/nestjs';
import {
  WorkbenchAuthGuard,
  type WorkbenchAuthenticatedRequest,
} from './workbench-auth.guard.js';
import { WorkbenchOpenApiGuard } from './workbench-openapi.guard.js';
import { WorkbenchSdkBridge } from './workbench-sdk.bridge.js';
import {
  WORKBENCH_PLATFORM_PORT,
  type WorkbenchPlatformPort,
} from './workbench.port.js';

@ApiTags('workbench')
@Controller()
export class WorkbenchController {
  constructor(
    @Inject(WORKBENCH_PLATFORM_PORT)
    private readonly platform: WorkbenchPlatformPort,
    private readonly sdkBridge: WorkbenchSdkBridge,
  ) {}

  @Get('workbench/manifest')
  @ApiOperation({ summary: '获取应用 Open API 与 Scope 声明清单' })
  getManifest() {
    return this.platform.getAppManifest();
  }

  @Get('workbench/status')
  @ApiOperation({ summary: '查看 Workbench 平台各项集成能力的真实就绪状态' })
  getCapabilityReadiness() {
    return {
      appId: this.platform.getAppManifest().appId,
      capabilities: this.platform.getCapabilityReadiness(),
    };
  }

  @Get('workbench/me')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '获取当前已校验的 Workbench SSO / 网关用户身份' })
  async getCurrentUser(@Req() req: WorkbenchAuthenticatedRequest) {
    if (!req.workbenchUser) {
      throw new UnauthorizedException({
        code: 'WORKBENCH_UNAUTHENTICATED',
        message: '当前请求未携带有效的 Workbench 身份凭据',
      });
    }
    return {
      identity: req.workbenchUser,
      synced: await this.platform.getSyncedUser(req.workbenchUser.userId),
    };
  }

  @Get('workbench/directory/roles')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '查询 Workbench 组织角色列表' })
  listDirectoryRoles() {
    return this.platform.listOrgRoles();
  }

  @Get('workbench/directory/users')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '查询 Workbench 可见用户列表' })
  listDirectoryUsers(
    @Query('keyword') keyword?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    return this.platform.listOrgUsers({
      keyword: keyword?.trim() || undefined,
      cursor: cursor?.trim() || undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get('workbench/directory/departments')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '查询 Workbench 部门列表' })
  listDirectoryDepartments(
    @Query('keyword') keyword?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    return this.platform.listOrgDepartments({
      keyword: keyword?.trim() || undefined,
      cursor: cursor?.trim() || undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Put('integration/users/:workbenchUserId')
  @HttpCode(HttpStatus.OK)
  @WorkbenchScope('users.sync')
  @WorkbenchIdentities('application')
  @UseGuards(WorkbenchOpenApiGuard)
  @ApiOperation({ summary: '接收 Workbench 平台推送的用户同步事件（官方 SDK 协议）' })
  syncPlatformUser(
    @Param('workbenchUserId') workbenchUserId: string,
    @Body() body: unknown,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.sdkBridge.handleOfficialUserSyncRequest(
      req.headers,
      req.method,
      workbenchUserId,
      body,
    );
  }
}
