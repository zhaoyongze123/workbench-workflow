import { z } from 'zod';
import { jsonValueSchema, type JsonValue } from './schema.js';

// ---------------------------------------------------------------------------
// Conductor 执行定义：字段名与 Conductor OSS 3.34.12 原生契约保持一致的最小投影。
// 不重写通用流程语义，未知原生字段通过 passthrough 保留，编译结果可直接提交引擎。
// ---------------------------------------------------------------------------

export const CONDUCTOR_SCHEMA_VERSION = 2;
/** 业务侧统一注册的 Workbench Agent 任务定义名，Worker 轮询并调用真实 Agent */
export const WORKBENCH_AGENT_TASK_NAME = 'workbench_agent';
/** Supervisor 受控调度任务定义名：Conductor 无原生对应，由 Worker 按 allowedAgents/maxSteps 受控调用 Agent */
export const WORKBENCH_SUPERVISOR_TASK_NAME = 'workbench_supervisor';

export const conductorTaskTypeSchema = z.enum([
  'SIMPLE',
  'SWITCH',
  'DECISION',
  'FORK_JOIN',
  'JOIN',
  'DO_WHILE',
  'HUMAN',
  'SUB_WORKFLOW',
  'START_WORKFLOW',
  'EVENT',
  'WAIT',
  'HTTP',
  'LAMBDA',
  'INLINE',
  'EXCLUSIVE_JOIN',
  'TERMINATE',
  'SET_VARIABLE',
  'NOOP',
]);
export type ConductorTaskType = z.infer<typeof conductorTaskTypeSchema>;

export const conductorWorkflowTaskSchema: z.ZodType<Record<string, unknown>> = z.lazy(() =>
  z
    .object({
      name: z.string().min(1),
      taskReferenceName: z.string().min(1),
      type: z.string().min(1),
      description: z.string().optional(),
      inputParameters: z.record(z.string(), jsonValueSchema).optional(),
      optional: z.boolean().optional(),
      permissive: z.boolean().optional(),
      retryCount: z.number().int().min(0).optional(),
      retryLogic: z.string().optional(),
      retryDelaySeconds: z.number().int().min(0).optional(),
      timeoutSeconds: z.number().int().min(1).optional(),
      responseTimeoutSeconds: z.number().int().min(1).optional(),
      startDelay: z.number().int().min(0).optional(),
      asyncComplete: z.boolean().optional(),
      /** SWITCH */
      evaluatorType: z.string().optional(),
      expression: z.string().optional(),
      decisionCases: z.record(z.string(), z.array(conductorWorkflowTaskSchema)).optional(),
      defaultCase: z.array(conductorWorkflowTaskSchema).optional(),
      /** FORK_JOIN / JOIN */
      forkTasks: z.array(z.array(conductorWorkflowTaskSchema)).optional(),
      joinOn: z.array(z.string()).optional(),
      joinMode: z.string().optional(),
      joinStatus: z.string().optional(),
      /** DO_WHILE */
      loopCondition: z.string().optional(),
      loopOver: z.array(conductorWorkflowTaskSchema).optional(),
      items: z.string().optional(),
      keepLastN: z.number().int().min(1).optional(),
      /** SUB_WORKFLOW（产品不允许嵌套，仅保留原生投影） */
      subWorkflowParam: z.record(z.string(), jsonValueSchema).optional(),
    })
    .passthrough()
);

export const conductorWorkflowDefSchema = z
  .object({
    name: z.string().min(1),
    version: z.number().int().min(1),
    schemaVersion: z.number().int().optional(),
    description: z.string().optional(),
    tasks: z.array(conductorWorkflowTaskSchema).min(1),
    inputParameters: z.array(z.string()).optional(),
    outputParameters: z.record(z.string(), jsonValueSchema).optional(),
    timeoutPolicy: z.enum(['TIME_OUT_WF', 'ALERT_ONLY']).optional(),
    timeoutSeconds: z.number().int().min(1).optional(),
    failureWorkflow: z.string().optional(),
    restartable: z.boolean().optional(),
    variables: z.record(z.string(), jsonValueSchema).optional(),
    metadata: z.record(z.string(), jsonValueSchema).optional(),
  })
  .passthrough();
export type ConductorWorkflowDef = z.infer<typeof conductorWorkflowDefSchema>;

export const conductorTaskDefSchema = z
  .object({
    name: z.string().min(1),
    description: z.string().optional(),
    retryCount: z.number().int().min(0),
    timeoutSeconds: z.number().int().min(1),
    responseTimeoutSeconds: z.number().int().min(1),
    pollTimeoutSeconds: z.number().int().min(1).optional(),
    timeoutPolicy: z.enum(['RETRY', 'TIME_OUT_WF', 'ALERT_ONLY']).optional(),
    retryLogic: z.enum(['FIXED', 'EXPONENTIAL_BACKOFF', 'LINEAR_BACKOFF']).optional(),
    retryDelaySeconds: z.number().int().min(0).optional(),
    concurrentExecLimit: z.number().int().min(1).optional(),
  })
  .passthrough();
export type ConductorTaskDef = z.infer<typeof conductorTaskDefSchema>;

export const conductorTaskResultStatusSchema = z.enum([
  'IN_PROGRESS',
  'FAILED',
  'FAILED_WITH_TERMINAL_ERROR',
  'COMPLETED',
  'CANCELED',
]);

export const conductorTaskResultSchema = z
  .object({
    workflowInstanceId: z.string().min(1),
    taskId: z.string().min(1),
    status: conductorTaskResultStatusSchema,
    callbackAfterSeconds: z.number().int().min(0).optional(),
    outputData: z.record(z.string(), jsonValueSchema).optional(),
    reasonForIncompletion: z.string().optional(),
    workerId: z.string().optional(),
  })
  .strict();
export type ConductorTaskResult = z.infer<typeof conductorTaskResultSchema>;

export const conductorWorkflowExecutionSchema = z
  .object({
    workflowId: z.string().min(1),
    workflowType: z.string().optional(),
    version: z.number().int().optional(),
    status: z.string(),
    input: z.record(z.string(), jsonValueSchema).optional(),
    output: z.record(z.string(), jsonValueSchema).optional(),
    reasonForIncompletion: z.string().optional(),
    startTime: z.number().optional(),
    endTime: z.number().optional(),
    tasks: z.array(z.record(z.string(), jsonValueSchema)).optional(),
  })
  .passthrough();
export type ConductorWorkflowExecution = z.infer<typeof conductorWorkflowExecutionSchema>;

/** 业务工作流 id 映射到 Conductor 工作流定义名，保证命名空间隔离与可追溯 */
export function toConductorWorkflowName(workflowId: string): string {
  return `ww_${workflowId}`;
}

export type JsonObject = { [key: string]: JsonValue };
