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
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  WorkbenchAuthGuard,
  type WorkbenchAuthenticatedRequest,
} from '../integrations/workbench/workbench-auth.guard.js';
import { TriggersService } from './triggers.service.js';

@ApiTags('triggers')
@Controller()
export class TriggersController {
  constructor(private readonly triggers: TriggersService) {}

  @Get('triggers')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '列出全部触发器（可按工作流筛选）' })
  list(
    @Req() req: WorkbenchAuthenticatedRequest,
    @Query('workflowId') workflowId?: string,
  ) {
    return this.triggers.listGlobal(workflowId || undefined, req.workbenchUser);
  }

  @Post('triggers/schedule-preview')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '按实际调度规则预览后续三次定时触发' })
  previewSchedule(@Body() body: unknown) {
    return this.triggers.previewSchedule(body);
  }

  @Get('workflows/:workflowId/triggers')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '列出工作流触发器' })
  listForWorkflow(
    @Param('workflowId') workflowId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.triggers.listForWorkflow(workflowId, req.workbenchUser);
  }

  @Post('workflows/:workflowId/triggers')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '创建工作流触发器（手动/定时/Webhook）' })
  create(
    @Param('workflowId') workflowId: string,
    @Body() body: unknown,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.triggers.create(workflowId, body, req.workbenchUser);
  }

  @Put('triggers/:triggerId')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '更新触发器配置或启停' })
  update(
    @Param('triggerId') triggerId: string,
    @Body() body: unknown,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.triggers.update(triggerId, body, req.workbenchUser);
  }

  @Post('triggers/:triggerId/enable')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '启用触发器' })
  enable(
    @Param('triggerId') triggerId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.triggers.setEnabled(triggerId, true, req.workbenchUser);
  }

  @Post('triggers/:triggerId/disable')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '停用触发器' })
  disable(
    @Param('triggerId') triggerId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.triggers.setEnabled(triggerId, false, req.workbenchUser);
  }

  @Delete('triggers/:triggerId')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '删除触发器' })
  async remove(
    @Param('triggerId') triggerId: string,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    await this.triggers.remove(triggerId, req.workbenchUser);
  }

  @Post('triggers/:triggerId/fire')
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '手动触发一次（按输入映射启动运行并记录触发记录）' })
  fire(
    @Param('triggerId') triggerId: string,
    @Body() body: unknown,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.triggers.fireFromApi(triggerId, body, req.workbenchUser);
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
  @UseGuards(WorkbenchAuthGuard)
  @ApiOperation({ summary: '触发记录列表（受理/拒绝及原因）' })
  listRecords(
    @Req() req: WorkbenchAuthenticatedRequest,
    @Query('workflowId') workflowId?: string,
    @Query('triggerId') triggerId?: string,
    @Query('limit') limit?: string,
  ) {
    return this.triggers.listRecords(
      {
        workflowId: workflowId || undefined,
        triggerId: triggerId || undefined,
        limit: limit ? Number(limit) : undefined,
      },
      req.workbenchUser,
    );
  }
}
