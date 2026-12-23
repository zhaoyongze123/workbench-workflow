import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ExecutionsService } from './executions.service.js';

@ApiTags('executions')
@Controller()
export class ExecutionsController {
  constructor(private readonly executions: ExecutionsService) {}

  @Post('workflows/:workflowId/runs')
  @ApiOperation({ summary: '按已发布版本启动真实运行' })
  startRun(@Param('workflowId') workflowId: string, @Body() body: unknown) {
    return this.executions.startRun(workflowId, body);
  }

  @Get('runs/:runId')
  @ApiOperation({ summary: '查询运行状态、实际任务输入输出与最终结果（实时读取 Conductor）' })
  getRun(@Param('runId') runId: string) {
    return this.executions.getRun(runId);
  }
}
