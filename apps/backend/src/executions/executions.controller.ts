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

  @Post('workflows/:workflowId/test-runs')
  @ApiOperation({ summary: '草稿测试运行（独立测试快照，不改变正式发布版本；可指定单节点）' })
  startTestRun(@Param('workflowId') workflowId: string, @Body() body: unknown) {
    return this.executions.startDraftTestRun(workflowId, body);
  }

  @Get('workflows/:workflowId/runs')
  @ApiOperation({ summary: '列出工作流运行记录（实时读取 Conductor 状态与任务详情）' })
  listRuns(@Param('workflowId') workflowId: string) {
    return this.executions.listRuns(workflowId);
  }

  @Get('runs/:runId')
  @ApiOperation({ summary: '查询运行状态、实际任务输入输出与最终结果（实时读取 Conductor）' })
  getRun(@Param('runId') runId: string) {
    return this.executions.getRun(runId);
  }

  @Post('runs/:runId/human-tasks/:taskId/complete')
  @ApiOperation({ summary: '提交人工任务输出并推进 Conductor HUMAN 任务完成' })
  completeHumanTask(
    @Param('runId') runId: string,
    @Param('taskId') taskId: string,
    @Body() body: unknown,
  ) {
    return this.executions.completeHumanTask(runId, taskId, body);
  }
}
