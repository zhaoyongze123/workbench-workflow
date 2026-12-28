import {
  Controller,
  Get,
  Inject,
  NotImplementedException,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  WorkbenchAuthGuard,
  type WorkbenchAuthenticatedRequest,
} from '../integrations/workbench/workbench-auth.guard.js';
import {
  UnsupportedCapabilityError,
  WORKBENCH_PORT,
  type WorkbenchPort,
} from '../integrations/workbench/workbench.port.js';
import { AgentReferencesService } from './agent-references.service.js';

@ApiTags('agents')
@UseGuards(WorkbenchAuthGuard)
@Controller('agents')
export class AgentsController {
  constructor(
    @Inject(WORKBENCH_PORT) private readonly workbench: WorkbenchPort,
    private readonly references: AgentReferencesService,
  ) {}

  @Get()
  @ApiOperation({ summary: '查询 Workbench 平台可用 Agent 目录' })
  async listAgents(@Req() req: WorkbenchAuthenticatedRequest) {
    try {
      const agents = await this.workbench.listAgents({
        userContext: req.workbenchUserContext,
      });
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

  @Get('references')
  @ApiOperation({ summary: '查询可见工作流中 Agent 的草稿及发布引用' })
  listReferences(
    @Query('agentCode') agentCode: string | undefined,
    @Req() req: WorkbenchAuthenticatedRequest,
  ) {
    return this.references.list(agentCode, req.workbenchUser);
  }
}
