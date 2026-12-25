import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  WorkbenchIdentities,
  WorkbenchScope,
} from '@basilos-ai/workbench-sdk/nestjs';
import { CapabilitiesService } from './capabilities.service.js';

@ApiTags('capabilities')
@Controller()
export class CapabilitiesController {
  constructor(private readonly capabilities: CapabilitiesService) {}

  @Get('capabilities')
  @ApiOperation({ summary: '列出全部能力开放配置' })
  listCapabilities() {
    return this.capabilities.listCapabilitiesGlobal();
  }

  @Get('workflows/:workflowId/capabilities')
  @ApiOperation({ summary: '列出工作流能力开放配置' })
  listCapabilitiesForWorkflow(@Param('workflowId') workflowId: string) {
    return this.capabilities.listCapabilitiesForWorkflow(workflowId);
  }

  @Post('workflows/:workflowId/capabilities')
  @ApiOperation({ summary: '开放当前发布版本为稳定能力' })
  openCapability(
    @Param('workflowId') workflowId: string,
    @Body() body: unknown,
  ) {
    return this.capabilities.openCapability(workflowId, body);
  }

  @Post('capabilities/:capabilityId/close')
  @ApiOperation({ summary: '关闭能力开放' })
  closeCapability(@Param('capabilityId') capabilityId: string) {
    return this.capabilities.setCapabilityEnabled(capabilityId, false);
  }

  @Post('capabilities/:capabilityId/open')
  @ApiOperation({ summary: '重新开放能力' })
  openExistingCapability(@Param('capabilityId') capabilityId: string) {
    return this.capabilities.setCapabilityEnabled(capabilityId, true);
  }

  @Get('capabilities/:capabilityId/compatibility')
  @ApiOperation({ summary: '检查能力快照与当前发布版本的版本兼容性' })
  getCompatibility(@Param('capabilityId') capabilityId: string) {
    return this.capabilities.getCapabilityCompatibility(capabilityId);
  }

  @Post('capabilities/:capabilityId/upgrade')
  @ApiOperation({ summary: '兼容时升级能力到当前发布版本' })
  upgradeCapability(@Param('capabilityId') capabilityId: string) {
    return this.capabilities.upgradeCapability(capabilityId);
  }

  @Get('open/capabilities/:key')
  @WorkbenchScope('workflow:capabilities:read')
  @WorkbenchIdentities('application', 'user_delegated')
  @ApiOperation({ summary: '按能力标识发现已开放能力' })
  discoverCapability(@Param('key') key: string) {
    return this.capabilities.getOpenCapability(key);
  }

  @Post('open/capabilities/:key/invoke')
  @WorkbenchScope('workflow:capabilities:invoke')
  @WorkbenchIdentities('application', 'user_delegated')
  @ApiOperation({ summary: '按能力标识异步调用并返回 Run' })
  invokeCapability(@Param('key') key: string, @Body() body: unknown) {
    return this.capabilities.invokeCapabilityByKey(key, body);
  }
}
