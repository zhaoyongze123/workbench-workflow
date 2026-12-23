import { Injectable } from '@nestjs/common';
import {
  UnsupportedCapabilityError,
  type AgentExecutionHandle,
  type AgentExecutionRequest,
  type AgentExecutionResult,
  type AgentSummary,
  type WorkbenchPort,
} from './workbench.port.js';

@Injectable()
export class WorkbenchAdapter implements WorkbenchPort {
  listAgents(): Promise<AgentSummary[]> {
    throw new UnsupportedCapabilityError('agent.list');
  }

  getAgent(_agentId: string): Promise<AgentSummary | null> {
    throw new UnsupportedCapabilityError('agent.get');
  }

  executeAgent(
    _request: AgentExecutionRequest,
  ): Promise<AgentExecutionHandle> {
    throw new UnsupportedCapabilityError('agent.execute');
  }

  getExecution(_executionId: string): Promise<AgentExecutionResult> {
    throw new UnsupportedCapabilityError('agent.execution.get');
  }

  cancelExecution(_executionId: string): Promise<void> {
    throw new UnsupportedCapabilityError('agent.execution.cancel');
  }
}
