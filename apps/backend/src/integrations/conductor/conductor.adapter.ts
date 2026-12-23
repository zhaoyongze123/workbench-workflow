import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createConductorClient } from '@io-orkes/conductor-javascript';

export type ConductorClientInstance = Awaited<
  ReturnType<typeof createConductorClient>
>;

/**
 * Conductor 引擎适配口。
 * 流程定义的启动、状态查询、调度与取消应集中在此层，业务模块不直接拼装引擎请求。
 * 客户端按需创建，避免应用启动阶段依赖 Conductor 可用性。
 */
@Injectable()
export class ConductorAdapter {
  private clientPromise?: Promise<ConductorClientInstance>;

  constructor(private readonly config: ConfigService) {}

  get serverUrl(): string {
    return this.config.get<string>('CONDUCTOR_URL') ?? 'http://localhost:8080';
  }

  getClient(): Promise<ConductorClientInstance> {
    this.clientPromise ??= createConductorClient({
      serverUrl: this.serverUrl,
      useEnvVars: false,
    });
    return this.clientPromise;
  }

  async isHealthy(): Promise<boolean> {
    try {
      const response = await fetch(`${this.serverUrl}/health`);
      if (!response.ok) {
        return false;
      }
      const body = (await response.json()) as { healthy?: boolean };
      return body.healthy === true;
    } catch {
      return false;
    }
  }
}
