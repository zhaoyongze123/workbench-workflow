import { Body, Controller, Delete, Get, Param, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { WorkflowsService } from './workflows.service.js';

@ApiTags('workflows')
@Controller('workflows')
export class WorkflowsController {
  constructor(private readonly workflows: WorkflowsService) {}

  @Get()
  @ApiOperation({ summary: '列出工作流草稿与发布版本' })
  list() {
    return this.workflows.list();
  }

  @Post()
  @ApiOperation({ summary: '创建工作流草稿' })
  create(@Body() body: unknown) {
    return this.workflows.create(body);
  }

  @Post('import')
  @ApiOperation({ summary: '导入工作流定义 JSON 为独立新工作流（触发器默认停用）' })
  importDefinition(@Body() body: unknown) {
    return this.workflows.importDefinition(body);
  }

  @Get(':id')
  @ApiOperation({ summary: '读取工作流草稿（画布 + 业务配置）' })
  get(@Param('id') id: string) {
    return this.workflows.get(id);
  }

  @Get(':id/export')
  @ApiOperation({ summary: '导出工作流定义 JSON（草稿亦可导出，自动脱敏）' })
  exportDefinition(@Param('id') id: string) {
    return this.workflows.exportDefinition(id);
  }

  @Put(':id')
  @ApiOperation({ summary: '保存工作流草稿' })
  saveDraft(@Param('id') id: string, @Body() body: unknown) {
    return this.workflows.saveDraft(id, body);
  }

  @Put(':id/settings')
  @ApiOperation({ summary: '更新工作流启停状态与并发策略' })
  updateSettings(@Param('id') id: string, @Body() body: unknown) {
    return this.workflows.updateSettings(id, body);
  }

  @Post(':id/validate')
  @ApiOperation({ summary: '发布前校验草稿（可传当前编辑态画布与业务配置）' })
  validate(@Param('id') id: string, @Body() body: unknown) {
    return this.workflows.validateDraft(id, body);
  }

  @Post(':id/publish')
  @ApiOperation({ summary: '编译并发布到 Conductor（版本自增）' })
  publish(@Param('id') id: string) {
    return this.workflows.publish(id);
  }

  @Get(':id/versions')
  @ApiOperation({ summary: '列出历史发布版本' })
  listVersions(@Param('id') id: string) {
    return this.workflows.listVersions(id);
  }

  @Post(':id/versions/:version/rollback')
  @ApiOperation({ summary: '重新校验并切换到历史发布版本' })
  rollback(@Param('id') id: string, @Param('version') version: string) {
    return this.workflows.rollback(id, version);
  }

  @Delete(':id')
  @ApiOperation({ summary: '删除工作流（含 Conductor 已发布定义与运行投影）' })
  async remove(@Param('id') id: string) {
    await this.workflows.remove(id);
  }
}
