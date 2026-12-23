import { Module } from '@nestjs/common';

// Conductor Worker 后续在此注册，接收任务后通过 WORKBENCH_PORT 调用真实 Agent 并回传结果
@Module({})
export class WorkersModule {}
