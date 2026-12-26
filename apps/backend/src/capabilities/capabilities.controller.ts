import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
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
} from '../integrations/workbench/workbench-auth.guard.js';
import {
  WorkbenchOpenApiGuard,
  type WorkbenchOpenApiRequest,
} from '../integrations/workbench/workbench-openapi.guard.js';
import { CapabilitiesService } from './capabilities.service.js';

@ApiTags('capabilities')
@Controller()
export class CapabilitiesController {
  constructor(private readonly capabilities: CapabilitiesService) {}

  @Get('capabilities')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '列出全部能力开放配置' })
  listCapabilities(@Req() req: WorkbenchAuthenticatedRequest) {
    return this.capabilities.listCapabilitiesGlobal(req.workbenchUser);
  }

  @Get('workflows/:workflowId/capabilities')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '列出工作流能力开放配置' })
  listCapabilitiesForWorkflow(
    @Param('workflowId') workflowId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.capabilities.listCapabilitiesForWorkflow(
      workflowId,
      req.workbenchUser,
    );
  }

  @Post('workflows/:workflowId/capabilities')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '开放当前发布版本为稳定能力' })
  openCapability(
    @Param('workflowId') workflowId: string,
    @Body() body: unknown,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.capabilities.openCapability(
      workflowId,
      body,
      req.workbenchUser,
    );
  }

  @Post('capabilities/:capabilityId/close')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '关闭能力开放' })
  closeCapability(
    @Param('capabilityId') capabilityId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.capabilities.setCapabilityEnabled(
      capabilityId,
      false,
      req.workbenchUser,
    );
  }

  @Post('capabilities/:capabilityId/open')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '重新开放能力' })
  openExistingCapability(
    @Param('capabilityId') capabilityId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.capabilities.setCapabilityEnabled(
      capabilityId,
      true,
      req.workbenchUser,
    );
  }

  @Get('capabilities/:capabilityId/compatibility')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '检查能力快照与当前发布版本的版本兼容性' })
  getCompatibility(
    @Param('capabilityId') capabilityId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.capabilities.getCapabilityCompatibility(
      capabilityId,
      req.workbenchUser,
    );
  }

  @Post('capabilities/:capabilityId/upgrade')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '兼容时升级能力到当前发布版本' })
  upgradeCapability(
    @Param('capabilityId') capabilityId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.capabilities.upgradeCapability(
      capabilityId,
      req.workbenchUser,
    );
  }

  @Get('open/capabilities/:key')
  @WorkbenchScope('workflow:capabilities:read')
  @WorkbenchIdentities('application', 'user_delegated')
  @UseGuards(WorkbenchOpenApiGuard)
  @ApiOperation({ summary: '按能力标识发现已开放能力' })
  discoverCapability(
    @Param('key') key: string,
    @Req() req: WorkbenchOpenApiRequest,
  ) {
    return this.capabilities.getOpenCapability(key, req.workbenchActor);
  }

  @Post('open/capabilities/:key/invoke')
  @WorkbenchScope('workflow:capabilities:invoke')
  @WorkbenchIdentities('application', 'user_delegated')
  @UseGuards(WorkbenchOpenApiGuard)
  @ApiOperation({ summary: '按能力标识异步调用并返回 Run' })
  invokeCapability(
    @Param('key') key: string,
    @Body() body: unknown,
    @Req() req: WorkbenchOpenApiRequest,
  ) {
    return this.capabilities.invokeCapabilityByKey(key, body, req.workbenchActor);
  }
}
