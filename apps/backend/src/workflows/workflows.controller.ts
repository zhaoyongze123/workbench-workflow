import { Body, Controller, Get, Param, Post, Put } from '@nestjs/common';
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

  @Get(':id')
  @ApiOperation({ summary: '读取工作流草稿（画布 + 业务配置）' })
  get(@Param('id') id: string) {
    return this.workflows.get(id);
  }

  @Put(':id')
  @ApiOperation({ summary: '保存工作流草稿' })
  saveDraft(@Param('id') id: string, @Body() body: unknown) {
    return this.workflows.saveDraft(id, body);
  }

  @Post(':id/publish')
  @ApiOperation({ summary: '编译并发布到 Conductor（版本自增）' })
  publish(@Param('id') id: string) {
    return this.workflows.publish(id);
  }
}
