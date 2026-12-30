import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  WorkbenchAuthGuard,
  type WorkbenchAuthenticatedRequest,
} from '../integrations/workbench/workbench-auth.guard.js';
import { WorkflowDelegationsService } from './workflow-delegations.service.js';
import { WorkflowsService } from './workflows.service.js';

@ApiTags('workflows')
@UseGuards(WorkbenchAuthGuard)
@Controller('workflows')
export class WorkflowsController {
  constructor(
    private readonly workflows: WorkflowsService,
    private readonly delegations: WorkflowDelegationsService,
  ) {}

  @Get()
  @ApiOperation({ summary: '列出工作流草稿与发布版本' })
  list(@Req() req: WorkbenchAuthenticatedRequest) {
    return this.workflows.list(req.workbenchUser);
  }

  @Post()
  @ApiOperation({ summary: '创建工作流草稿' })
  create(@Body() body: unknown, @Req() req: WorkbenchAuthenticatedRequest) {
    return this.workflows.create(body, req.workbenchUser);
  }

  @Post('import')
  @ApiOperation({
    summary: '导入工作流定义 JSON 为独立新工作流（触发器默认停用）',
  })
  importDefinition(
    @Body() body: unknown,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.workflows.importDefinition(body, req.workbenchUser);
  }

  @Get(':id')
  @ApiOperation({ summary: '读取工作流草稿（画布 + 业务配置）' })
  get(@Param('id') id: string, @Req() req: WorkbenchAuthenticatedRequest) {
    return this.workflows.get(id, req.workbenchUser);
  }

  @Get(':id/test-input-history')
  @ApiOperation({ summary: '读取当前工作流最近运行输入供草稿测试复用' })
  testInputHistory(
    @Param('id') id: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.workflows.listTestInputHistory(id, req.workbenchUser);
  }

  @Get(':id/export')
  @ApiOperation({ summary: '导出工作流定义 JSON（草稿亦可导出，自动脱敏）' })
  exportDefinition(
    @Param('id') id: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.workflows.exportDefinition(id, req.workbenchUser);
  }

  @Put(':id')
  @ApiOperation({ summary: '保存工作流草稿' })
  saveDraft(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.workflows.saveDraft(id, body, req.workbenchUser);
  }

  @Put(':id/settings')
  @ApiOperation({ summary: '更新工作流启停状态与并发策略' })
  updateSettings(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.workflows.updateSettings(id, body, req.workbenchUser);
  }

  @Get(':id/notification-config')
  @ApiOperation({ summary: '获取工作流失败站内信通知配置' })
  getNotificationConfig(
    @Param('id') id: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.workflows.getNotificationConfig(id, req.workbenchUser);
  }

  @Patch(':id/notification-config')
  @ApiOperation({ summary: '更新工作流失败站内信通知配置' })
  updateNotificationConfig(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.workflows.updateNotificationConfig(id, body, req.workbenchUser);
  }

  @Get(':id/delegation')
  @ApiOperation({ summary: '查询工作流离线后台执行授权状态' })
  getDelegation(
    @Param('id') id: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.delegations.getStatus(id, req.workbenchUser);
  }

  @Post(':id/delegation/request')
  @ApiOperation({ summary: '创建工作流离线后台执行授权申请' })
  requestDelegation(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.delegations.requestDelegation(
      id,
      body,
      req.workbenchUser,
      req.workbenchUserContext,
    );
  }

  @Post(':id/delegation/approve')
  @ApiOperation({ summary: '在线用户直接确认工作流离线后台执行授权（SDK approveOfflineDelegation）' })
  approveDelegation(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.delegations.approveDelegation(
      id,
      body,
      req.workbenchUser,
      req.workbenchUserContext,
    );
  }

  @Post(':id/delegation/poll')
  @ApiOperation({ summary: '轮询并核验工作流离线后台执行授权结果' })
  pollDelegation(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.delegations.pollDelegation(id, body, req.workbenchUser);
  }

  @Delete(':id/delegation')
  @ApiOperation({ summary: '撤销工作流离线后台执行授权' })
  revokeDelegation(
    @Param('id') id: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.delegations.revokeDelegation(id, req.workbenchUser);
  }

  @Post(':id/validate')
  @ApiOperation({ summary: '发布前校验草稿（可传当前编辑态画布与业务配置）' })
  validate(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.workflows.validateDraft(id, body, req.workbenchUser);
  }

  @Post(':id/publish')
  @ApiOperation({ summary: '编译并发布到 Conductor（支持 3 位语义化版本号）' })
  publish(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.workflows.publish(id, req.workbenchUser, body);
  }

  @Get(':id/versions')
  @ApiOperation({ summary: '列出历史发布版本' })
  listVersions(
    @Param('id') id: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.workflows.listVersions(id, req.workbenchUser);
  }

  @Post(':id/versions/:version/rollback')
  @ApiOperation({ summary: '重新校验并切换到历史发布版本' })
  rollback(
    @Param('id') id: string,
    @Param('version') version: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.workflows.rollback(id, version, req.workbenchUser);
  }

  @Delete(':id')
  @ApiOperation({ summary: '删除工作流（含 Conductor 已发布定义与运行投影）' })
  async remove(
    @Param('id') id: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    await this.workflows.remove(id, req.workbenchUser);
  }
}
