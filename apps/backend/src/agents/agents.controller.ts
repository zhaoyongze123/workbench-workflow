import {
  Controller,
  Get,
  Inject,
  NotImplementedException,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { WorkbenchAuthGuard } from '../integrations/workbench/workbench-auth.guard.js';
import {
  UnsupportedCapabilityError,
  WORKBENCH_PORT,
  type WorkbenchPort,
} from '../integrations/workbench/workbench.port.js';

@ApiTags('agents')
@UseGuards(WorkbenchAuthGuard)
@Controller('agents')
export class AgentsController {
  constructor(
    @Inject(WORKBENCH_PORT) private readonly workbench: WorkbenchPort,
  ) {}

  @Get()
  @ApiOperation({ summary: '查询 Workbench 平台可用 Agent 目录' })
  async listAgents() {
    try {
      const agents = await this.workbench.listAgents();
      return agents.map((agent) => ({
        code: agent.id,
        name: agent.name,
        role: agent.description ?? '',
        description: agent.description ?? '',
      }));
    } catch (error) {
      if (error instanceof UnsupportedCapabilityError) {
        throw new NotImplementedException({
          code: 'CAPABILITY_UNSUPPORTED',
          message: 'Agent 目录能力暂未在 Workbench 平台开放',
        });
      }
      throw error;
    }
  }
}
