import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CapabilitiesService } from './capabilities.service.js';

@ApiTags('sharing-capabilities')
@Controller()
export class CapabilitiesController {
  constructor(private readonly capabilities: CapabilitiesService) {}

  @Get('shares')
  @ApiOperation({ summary: '列出全部分享快照' })
  listShares() {
    return this.capabilities.listSharesGlobal();
  }

  @Get('workflows/:workflowId/shares')
  @ApiOperation({ summary: '列出工作流分享快照' })
  listSharesForWorkflow(@Param('workflowId') workflowId: string) {
    return this.capabilities.listSharesForWorkflow(workflowId);
  }

  @Post('workflows/:workflowId/shares')
  @ApiOperation({ summary: '基于当前发布版本创建分享快照' })
  createShare(
    @Param('workflowId') workflowId: string,
    @Body() body: unknown,
  ) {
    return this.capabilities.createShare(workflowId, body);
  }

  @Delete('shares/:shareId')
  @ApiOperation({ summary: '撤销分享快照' })
  revokeShare(@Param('shareId') shareId: string) {
    return this.capabilities.revokeShare(shareId);
  }

  @Get('shares/token/:token')
  @ApiOperation({ summary: '按分享 token 查询分享快照概要' })
  getShare(@Param('token') token: string) {
    return this.capabilities.getShareByToken(token);
  }

  @Post('shares/token/:token/import')
  @ApiOperation({ summary: '导入分享为新工作流草稿（触发器默认停用）' })
  importShare(@Param('token') token: string, @Body() body: unknown) {
    return this.capabilities.importShareByToken(token, body);
  }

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
  @ApiOperation({ summary: '按能力标识发现已开放能力' })
  discoverCapability(@Param('key') key: string) {
    return this.capabilities.getOpenCapability(key);
  }

  @Post('open/capabilities/:key/invoke')
  @ApiOperation({ summary: '按能力标识异步调用并返回 Run' })
  invokeCapability(@Param('key') key: string, @Body() body: unknown) {
    return this.capabilities.invokeCapabilityByKey(key, body);
  }
}
