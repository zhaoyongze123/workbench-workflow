import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { TriggersService } from './triggers.service.js';

@ApiTags('triggers')
@Controller()
export class TriggersController {
  constructor(private readonly triggers: TriggersService) {}

  @Get('triggers')
  @ApiOperation({ summary: '列出全部触发器（可按工作流筛选）' })
  list(@Query('workflowId') workflowId?: string) {
    return this.triggers.listGlobal(workflowId || undefined);
  }

  @Get('workflows/:workflowId/triggers')
  @ApiOperation({ summary: '列出工作流触发器' })
  listForWorkflow(@Param('workflowId') workflowId: string) {
    return this.triggers.listForWorkflow(workflowId);
  }

  @Post('workflows/:workflowId/triggers')
  @ApiOperation({ summary: '创建工作流触发器（手动/定时/Webhook）' })
  create(@Param('workflowId') workflowId: string, @Body() body: unknown) {
    return this.triggers.create(workflowId, body);
  }

  @Put('triggers/:triggerId')
  @ApiOperation({ summary: '更新触发器配置或启停' })
  update(@Param('triggerId') triggerId: string, @Body() body: unknown) {
    return this.triggers.update(triggerId, body);
  }

  @Post('triggers/:triggerId/enable')
  @ApiOperation({ summary: '启用触发器' })
  enable(@Param('triggerId') triggerId: string) {
    return this.triggers.setEnabled(triggerId, true);
  }

  @Post('triggers/:triggerId/disable')
  @ApiOperation({ summary: '停用触发器' })
  disable(@Param('triggerId') triggerId: string) {
    return this.triggers.setEnabled(triggerId, false);
  }

  @Delete('triggers/:triggerId')
  @ApiOperation({ summary: '删除触发器' })
  async remove(@Param('triggerId') triggerId: string) {
    await this.triggers.remove(triggerId);
  }

  @Post('triggers/:triggerId/fire')
  @ApiOperation({ summary: '手动触发一次（按输入映射启动运行并记录触发记录）' })
  fire(@Param('triggerId') triggerId: string, @Body() body: unknown) {
    return this.triggers.fireFromApi(triggerId, body);
  }

  @Post('webhooks/:triggerId')
  @ApiOperation({ summary: 'Webhook 触发入口（可选密钥请求头校验）' })
  webhook(
    @Param('triggerId') triggerId: string,
    @Body() body: unknown,
    @Headers('x-webhook-secret') secret?: string,
  ) {
    return this.triggers.receiveWebhook(triggerId, body ?? {}, secret);
  }

  @Get('trigger-records')
  @ApiOperation({ summary: '触发记录列表（受理/拒绝及原因）' })
  listRecords(
    @Query('workflowId') workflowId?: string,
    @Query('triggerId') triggerId?: string,
    @Query('limit') limit?: string,
  ) {
    return this.triggers.listRecords({
      workflowId: workflowId || undefined,
      triggerId: triggerId || undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }
}
