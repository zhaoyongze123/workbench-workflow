import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type {
  ConductorTaskDef,
  ConductorWorkflowDef,
  EditorCanvasDocument,
  JsonValue,
  WorkbenchBusinessConfig,
} from '@workbench-workflow/contracts';

export type PublishedWorkflowSnapshot = {
  canvas: EditorCanvasDocument;
  business: WorkbenchBusinessConfig;
  workflowDef: ConductorWorkflowDef;
  taskDef: ConductorTaskDef;
};

export type WorkflowConcurrencyPolicy = 'allow' | 'reject';

export type WorkflowFailureNotificationConfig = {
  enabled: boolean;
  completionMode: 'shared' | 'individual';
  recipientUsers: string[];
  recipientRoleIds: string[];
};

/**
 * 工作流草稿与发布快照。
 * 草稿与正式版本严格分离：正式运行只读取 publishedSnapshot 与 publishedVersion。
 * enabled 为独立启停状态，与发布版本解耦；concurrencyPolicy 控制正式运行并发策略。
 */
export const workflows = pgTable(
  'workflows',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 200 }).notNull(),
    ownerUserId: varchar('owner_user_id', { length: 120 }),
    canvas: jsonb('canvas').$type<EditorCanvasDocument>().notNull(),
    businessConfig: jsonb('business_config').$type<WorkbenchBusinessConfig>().notNull(),
    draftRevision: integer('draft_revision').notNull().default(1),
    publishedVersion: integer('published_version'),
    publishedVersionLabel: varchar('published_version_label', { length: 32 }),
    publishedDraftRevision: integer('published_draft_revision'),
    publishedDefinition: jsonb('published_definition').$type<ConductorWorkflowDef>(),
    publishedSnapshot: jsonb('published_snapshot').$type<PublishedWorkflowSnapshot>(),
    enabled: boolean('enabled').notNull().default(true),
    concurrencyPolicy: varchar('concurrency_policy', { length: 16 })
      .$type<WorkflowConcurrencyPolicy>()
      .notNull()
      .default('allow'),
    failureNotificationConfig: jsonb('failure_notification_config')
      .$type<WorkflowFailureNotificationConfig | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('workflows_updated_at_idx').on(table.updatedAt),
    index('workflows_owner_user_id_idx').on(table.ownerUserId),
  ],
);

/**
 * 发布版本历史：每次正式发布保存一份不可变快照，
 * 回滚只切换 workflows.publishedVersion 指向，不覆盖历史版本。
 */
export const workflowVersions = pgTable(
  'workflow_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workflowId: uuid('workflow_id')
      .notNull()
      .references(() => workflows.id),
    version: integer('version').notNull(),
    versionLabel: varchar('version_label', { length: 32 }),
    releaseNotes: text('release_notes'),
    definition: jsonb('definition').$type<ConductorWorkflowDef>().notNull(),
    snapshot: jsonb('snapshot').$type<PublishedWorkflowSnapshot>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('workflow_versions_workflow_version_idx').on(
      table.workflowId,
      table.version,
    ),
  ],
);

export type WorkflowRunKind = 'production' | 'test';
export type WorkflowRunSource =
  | 'manual'
  | 'trigger'
  | 'webhook'
  | 'schedule'
  | 'event'
  | 'rerun'
  | 'capability';

export type TriggerType = 'manual' | 'schedule' | 'webhook' | 'event';

export type TriggerInputMapping = Record<
  string,
  { source: 'payload'; path: string } | { source: 'literal'; value: JsonValue }
>;

/**
 * 工作流触发器：手动、定时、Webhook。
 * config 保存各类型专属配置（inputMapping/staticInput/cronExpression/zoneId/secret 等）。
 */
export const workflowTriggers = pgTable(
  'workflow_triggers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workflowId: uuid('workflow_id')
      .notNull()
      .references(() => workflows.id),
    name: varchar('name', { length: 200 }).notNull(),
    type: varchar('type', { length: 16 }).$type<TriggerType>().notNull(),
    config: jsonb('config').$type<Record<string, JsonValue>>().notNull().default({}),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('workflow_triggers_workflow_updated_idx').on(
      table.workflowId,
      table.updatedAt,
    ),
    index('workflow_triggers_type_enabled_idx').on(table.type, table.enabled),
  ],
);

/**
 * 触发记录：记录手动/触发器/定时/重跑/能力调用的受理与拒绝原因，
 * runId 关联 workflow_runs，拒绝记录不产生 Run。
 */
export const triggerRecords = pgTable(
  'trigger_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workflowId: uuid('workflow_id')
      .notNull()
      .references(() => workflows.id),
    triggerId: uuid('trigger_id').references(() => workflowTriggers.id, {
      onDelete: 'set null',
    }),
    runId: uuid('run_id'),
    workflowVersion: integer('workflow_version'),
    slotMinute: bigint('slot_minute', { mode: 'number' }),
    dispatchStartedAt: timestamp('dispatch_started_at', { withTimezone: true }),
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
    source: varchar('source', { length: 24 }).$type<WorkflowRunSource>().notNull(),
    status: varchar('status', { length: 16 })
      .$type<'pending' | 'unknown' | 'accepted' | 'rejected'>()
      .notNull(),
    reason: varchar('reason', { length: 1000 }),
    input: jsonb('input').$type<Record<string, JsonValue>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('trigger_records_recovery_idx').on(table.status, table.checkedAt),
    index('trigger_records_admission_idx').on(table.workflowId, table.status),
    index('trigger_records_created_at_idx').on(table.createdAt),
    index('trigger_records_workflow_created_idx').on(
      table.workflowId,
      table.createdAt,
    ),
    index('trigger_records_trigger_created_idx').on(
      table.triggerId,
      table.createdAt,
    ),
  ],
);

/**
 * 正式记录关联不可变发布版本，测试记录保存实际编译范围。
 * engineStatus 仅供索引与筛选，按引擎回执刷新，控制操作使旧查询失效。
 * kind/testNodeId 用于区分正式运行与草稿测试（测试使用独立 Conductor 定义，不影响发布版本）。
 */
export const workflowRuns = pgTable(
  'workflow_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workflowId: uuid('workflow_id')
      .notNull()
      .references(() => workflows.id),
    workflowVersion: integer('workflow_version').notNull(),
    kind: varchar('kind', { length: 16 })
      .$type<WorkflowRunKind>()
      .notNull()
      .default('production'),
    definitionSnapshot: jsonb('definition_snapshot').$type<Pick<PublishedWorkflowSnapshot, 'canvas' | 'business'>>(),
    businessIdentifier: text('business_identifier'),
    engineStatus: varchar('engine_status', { length: 32 }),
    statusRevision: integer('status_revision').notNull().default(0),
    testNodeId: varchar('test_node_id', { length: 120 }),
    source: varchar('source', { length: 24 })
      .$type<WorkflowRunSource>()
      .notNull()
      .default('manual'),
    triggerId: uuid('trigger_id').references(() => workflowTriggers.id, {
      onDelete: 'set null',
    }),
    conductorWorkflowId: varchar('conductor_workflow_id', { length: 120 }).notNull(),
    input: jsonb('input').$type<Record<string, JsonValue>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('workflow_runs_engine_status_idx').on(table.engineStatus, table.createdAt, table.id),
    index('workflow_runs_created_at_idx').on(table.createdAt),
    index('workflow_runs_workflow_created_idx').on(
      table.workflowId,
      table.createdAt,
    ),
    index('workflow_runs_workflow_kind_created_idx').on(
      table.workflowId,
      table.kind,
      table.createdAt,
    ),
    index('workflow_runs_conductor_id_idx').on(table.conductorWorkflowId),
  ],
);

export type CapabilityManifest = {
  inputSchema: Array<{ name: string; type: string; required?: boolean }>;
  outputs: Array<{ name: string }>;
};

/**
 * 能力开放：以稳定的 capabilityKey 对外暴露某个固定发布版本。
 * manifest 记录开放时的输入/输出契约，用于版本升级时做兼容检查。
 */
export const workflowCapabilities = pgTable(
  'workflow_capabilities',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workflowId: uuid('workflow_id')
      .notNull()
      .references(() => workflows.id),
    key: varchar('key', { length: 120 }).notNull().unique(),
    name: varchar('name', { length: 200 }).notNull(),
    version: integer('version').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    snapshot: jsonb('snapshot').$type<PublishedWorkflowSnapshot>().notNull(),
    manifest: jsonb('manifest').$type<CapabilityManifest>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('workflow_capabilities_workflow_updated_idx').on(
      table.workflowId,
      table.updatedAt,
    ),
  ],
);

/**
 * Agent 运行会话持久化：按 Conductor 实例、节点与 agentCode 维度隔离保存，
 * 避免进程重启丢失、多实例不共享或同 Run 同 Agent 不同节点串用会话。
 */
export const workflowRunSessions = pgTable(
  'workflow_run_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conductorWorkflowId: varchar('conductor_workflow_id', { length: 120 }).notNull(),
    nodeId: varchar('node_id', { length: 120 }).notNull().default(''),
    agentCode: varchar('agent_code', { length: 120 }).notNull(),
    sessionId: varchar('session_id', { length: 200 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('workflow_run_sessions_wf_node_agent_idx').on(
      table.conductorWorkflowId,
      table.nodeId,
      table.agentCode,
    ),
  ],
);

export type AgentExecutionPersistStatus =
  | 'submitting'
  | 'unknown_submit_outcome'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export type AgentExecutionUsageRecord = {
  run?: {
    inputTokens?: string | null;
    outputTokens?: string | null;
    totalTokens?: string | null;
    cacheReadTokens?: string | null;
    cacheWriteTokens?: string | null;
    cachedTokens?: string | null;
    credits?: string | null;
    partial?: boolean;
  };
  conversation?: {
    inputTokens?: string | null;
    outputTokens?: string | null;
    totalTokens?: string | null;
    credits?: string | null;
    partial?: boolean;
  };
};

/**
 * 外部 Agent 远端执行关联持久化：
 * 将 idempotencyKey -> remoteRunId / conversationId / resultUrl / streamUrl 落库，
 * 保证 Worker 重启或 Conductor 任务重试时可恢复查询，不盲目重放有副作用的 Agent 调用。
 */
export const agentExecutions = pgTable(
  'agent_executions',
  {
    idempotencyKey: varchar('idempotency_key', { length: 255 }).primaryKey(),
    requestId: varchar('request_id', { length: 64 }),
    conductorWorkflowId: varchar('conductor_workflow_id', { length: 120 }).notNull(),
    conductorTaskId: varchar('conductor_task_id', { length: 120 }).notNull(),
    nodeId: varchar('node_id', { length: 120 }).notNull().default(''),
    agentCode: varchar('agent_code', { length: 120 }).notNull(),
    remoteRunId: varchar('remote_run_id', { length: 200 }),
    conversationId: varchar('conversation_id', { length: 200 }),
    resultUrl: varchar('result_url', { length: 1000 }),
    streamUrl: varchar('stream_url', { length: 1000 }),
    inputMessage: text('input_message'),
    answer: text('answer'),
    modelName: varchar('model_name', { length: 120 }),
    interactionRequired: boolean('interaction_required').notNull().default(false),
    usage: jsonb('usage').$type<AgentExecutionUsageRecord | null>(),
    authMode: varchar('auth_mode', { length: 32 }).$type<
      'application' | 'offline_delegation' | 'user_delegated'
    >(),
    delegationGrantId: varchar('delegation_grant_id', { length: 120 }),
    status: varchar('status', { length: 32 })
      .$type<AgentExecutionPersistStatus>()
      .notNull(),
    lastError: varchar('last_error', { length: 1000 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('agent_executions_wf_idx').on(table.conductorWorkflowId),
    index('agent_executions_remote_run_idx').on(table.remoteRunId),
  ],
);

/**
 * Workbench 用户同步表（遵循官方 SDK USER_SYNC_OPERATION 协议）：
 * 持久化成员启用状态、版本与档案，防止重复或过期事件覆盖。
 */
export const workbenchUsers = pgTable('workbench_users', {
  workbenchUserId: varchar('workbench_user_id', { length: 120 }).primaryKey(),
  active: boolean('active').notNull().default(true),
  version: integer('version').notNull().default(0),
  username: varchar('username', { length: 200 }),
  displayName: varchar('display_name', { length: 200 }),
  email: varchar('email', { length: 320 }),
  roles: jsonb('roles').$type<string[]>().notNull().default([]),
  profile: jsonb('profile').$type<Record<string, unknown> | null>(),
  syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * 定时触发器分钟级去重槽位：用 PostgreSQL 唯一约束保证多实例/重启不重复触发同一分钟。
 */
export const triggerScheduleSlots = pgTable(
  'trigger_schedule_slots',
  {
    triggerId: uuid('trigger_id')
      .notNull()
      .references(() => workflowTriggers.id, { onDelete: 'cascade' }),
    slotMinute: bigint('slot_minute', { mode: 'number' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: 'trigger_schedule_slots_pk',
      columns: [table.triggerId, table.slotMinute],
    }),
  ],
);

export type WorkflowDelegationStatus =
  | 'pending'
  | 'approved'
  | 'expired'
  | 'revoked'
  | 'invalid';

/**
 * CAP-04 离线用户委托授权记录：
 * 绑定 workflowId 与 ownerUserId，仅保存经用户本人确认的 grantId 与到期时间，不存储登录令牌。
 */
export const workflowDelegations = pgTable(
  'workflow_delegations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workflowId: uuid('workflow_id')
      .notNull()
      .references(() => workflows.id, { onDelete: 'cascade' }),
    ownerUserId: varchar('owner_user_id', { length: 120 }).notNull(),
    requestId: varchar('request_id', { length: 120 }).notNull().unique(),
    grantId: varchar('grant_id', { length: 120 }),
    status: varchar('status', { length: 24 })
      .$type<WorkflowDelegationStatus>()
      .notNull()
      .default('pending'),
    requestedScopes: jsonb('requested_scopes').$type<string[]>().notNull().default([]),
    grantedScopes: jsonb('granted_scopes').$type<string[]>().notNull().default([]),
    description: varchar('description', { length: 500 }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    lastError: varchar('last_error', { length: 1000 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('workflow_delegations_wf_status_idx').on(table.workflowId, table.status),
    index('workflow_delegations_owner_status_idx').on(table.ownerUserId, table.status),
  ],
);

export type InboxNotificationStatus =
  | 'sent'
  | 'completed'
  | 'expired'
  | 'uncertain'
  | 'failed';

export type InboxNotificationKind = 'run_failed' | 'human_intervention';

export type AgentHumanInterventionStatus =
  | 'pending'
  | 'resuming'
  | 'resolved'
  | 'cancelled'
  | 'failed';

export type AgentHumanOptionRecord = {
  label: string;
  value: string;
  description?: string;
};

/**
 * Agent 运行期人工介入挂起记录：
 * 当 Agent 因缺业务信息/决策歧义返回 `_needHuman` 时挂起当前节点（不标红报错），
 * 收集人工选择或自定义输入后，沿用同一 `conversationId` 续发下一轮消息。
 */
export const agentHumanInterventions = pgTable(
  'agent_human_interventions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workflowId: uuid('workflow_id')
      .notNull()
      .references(() => workflows.id, { onDelete: 'cascade' }),
    runId: uuid('run_id')
      .notNull()
      .references(() => workflowRuns.id, { onDelete: 'cascade' }),
    conductorWorkflowId: varchar('conductor_workflow_id', { length: 120 }).notNull(),
    conductorTaskId: varchar('conductor_task_id', { length: 120 }).notNull(),
    nodeId: varchar('node_id', { length: 120 }).notNull().default(''),
    agentCode: varchar('agent_code', { length: 120 }).notNull(),
    conversationId: varchar('conversation_id', { length: 200 }),
    sessionMode: varchar('session_mode', { length: 16 })
      .$type<'isolated' | 'run'>()
      .notNull()
      .default('isolated'),
    outputSchema: jsonb('output_schema').$type<Record<string, unknown>[] | null>(),
    round: integer('round').notNull().default(1),
    question: text('question').notNull(),
    options: jsonb('options')
      .$type<AgentHumanOptionRecord[]>()
      .notNull()
      .default([]),
    allowCustomInput: boolean('allow_custom_input').notNull().default(true),
    inputPlaceholder: varchar('input_placeholder', { length: 300 }),
    status: varchar('status', { length: 24 })
      .$type<AgentHumanInterventionStatus>()
      .notNull()
      .default('pending'),
    selectedOption: varchar('selected_option', { length: 200 }),
    customInput: text('custom_input'),
    actorUserId: varchar('actor_user_id', { length: 120 }),
    lastError: varchar('last_error', { length: 1000 }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('agent_human_interventions_run_status_idx').on(table.runId, table.status),
    index('agent_human_interventions_wf_task_idx').on(
      table.conductorWorkflowId,
      table.conductorTaskId,
    ),
    index('agent_human_interventions_status_updated_idx').on(
      table.status,
      table.updatedAt,
    ),
  ],
);

/**
 * CAP-06 交互式站内信发送记录（用于失败通知去重、人工介入卡片、状态追踪与异常对账）。
 */
export const inboxNotificationRecords = pgTable(
  'inbox_notification_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workflowId: uuid('workflow_id')
      .notNull()
      .references(() => workflows.id, { onDelete: 'cascade' }),
    runId: uuid('run_id')
      .notNull()
      .references(() => workflowRuns.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 32 })
      .$type<InboxNotificationKind>()
      .notNull()
      .default('run_failed'),
    interventionId: uuid('intervention_id').references(
      () => agentHumanInterventions.id,
      { onDelete: 'cascade' },
    ),
    notificationId: varchar('notification_id', { length: 120 }),
    idempotencyKey: varchar('idempotency_key', { length: 128 }).notNull().unique(),
    completionMode: varchar('completion_mode', { length: 24 })
      .$type<'shared' | 'individual'>()
      .notNull()
      .default('shared'),
    status: varchar('status', { length: 24 })
      .$type<InboxNotificationStatus>()
      .notNull()
      .default('sent'),
    recipientUsers: jsonb('recipient_users').$type<string[]>().notNull().default([]),
    lastError: varchar('last_error', { length: 1000 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('inbox_notification_records_run_idx').on(table.runId),
    index('inbox_notification_records_intervention_idx').on(table.interventionId),
  ],
);

/**
 * CAP-06 交互式站内信 Action 回调幂等执行记录：
 * 以网关透传的 Idempotency-Key 作为 actionExecutionId 防重并支持对账核查。
 */
export const inboxActionExecutions = pgTable(
  'inbox_action_executions',
  {
    actionExecutionId: varchar('action_execution_id', { length: 128 }).primaryKey(),
    runId: uuid('run_id').notNull(),
    actorUserId: varchar('actor_user_id', { length: 120 }).notNull(),
    actionKey: varchar('action_key', { length: 120 }).notNull(),
    reason: text('reason'),
    resultJson: jsonb('result_json').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('inbox_action_executions_run_idx').on(table.runId),
  ],
);

/**
 * AX 写操作数据库级并发安全幂等记录：
 * 绑定 (ownerUserId, action, idempotencyKey) 与请求指纹 requestHash，
 * 防止并发、进程重启或多实例场景下的重复创建/发布/执行与跨资源键误用。
 */
export const axIdempotencyRecords = pgTable(
  'ax_idempotency_records',
  {
    ownerUserId: varchar('owner_user_id', { length: 120 }).notNull(),
    action: varchar('action', { length: 64 }).notNull(),
    idempotencyKey: varchar('idempotency_key', { length: 128 }).notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    status: varchar('status', { length: 20 })
      .$type<'processing' | 'completed' | 'unknown'>()
      .notNull(),
    responseJson: jsonb('response_json').$type<Record<string, unknown> | null>(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: 'ax_idempotency_records_pk',
      columns: [table.ownerUserId, table.action, table.idempotencyKey],
    }),
    index('ax_idempotency_records_expires_idx').on(table.expiresAt),
  ],
);

export type ArtifactStorageDriver = 'local' | 's3';

/**
 * Workflow 自管文件产物元数据表：
 * 对外仅暴露不含凭证的 ref（art_<32hex>），原件存储在本地磁盘或 S3/阿里云 OSS。
 */
export const workflowArtifacts = pgTable(
  'workflow_artifacts',
  {
    ref: varchar('ref', { length: 64 }).primaryKey(),
    workflowId: uuid('workflow_id')
      .notNull()
      .references(() => workflows.id, { onDelete: 'cascade' }),
    runId: uuid('run_id').references(() => workflowRuns.id, {
      onDelete: 'cascade',
    }),
    conductorWorkflowId: varchar('conductor_workflow_id', { length: 120 }),
    conductorTaskId: varchar('conductor_task_id', { length: 120 }),
    sourceNodeId: varchar('source_node_id', { length: 120 })
      .notNull()
      .default(''),
    sourceOutputId: varchar('source_output_id', { length: 120 }),
    ownerUserId: varchar('owner_user_id', { length: 120 }),
    label: varchar('label', { length: 120 }),
    storageDriver: varchar('storage_driver', { length: 24 })
      .$type<ArtifactStorageDriver>()
      .notNull(),
    objectKey: varchar('object_key', { length: 512 }).notNull(),
    fileName: varchar('file_name', { length: 255 }).notNull(),
    mimeType: varchar('mime_type', { length: 255 })
      .notNull()
      .default('application/octet-stream'),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: varchar('sha256', { length: 64 }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index('workflow_artifacts_run_idx').on(table.runId, table.createdAt),
    index('workflow_artifacts_cwf_idx').on(
      table.conductorWorkflowId,
      table.createdAt,
    ),
    index('workflow_artifacts_expires_idx').on(table.expiresAt),
  ],
);

export type PlatformEventInboxStatus =
  | 'pending'
  | 'processing'
  | 'processed'
  | 'failed';

/**
 * Workbench 事件中心收件箱：
 * 先原子落库再返回 x-workbench-event-ack，随后异步分发并支持指数退避重试；
 * 以 (subscriptionId, eventId) 唯一约束保证并发与重投幂等。
 */
export const platformEventInbox = pgTable(
  'platform_event_inbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    subscriptionId: varchar('subscription_id', { length: 120 }).notNull(),
    eventId: varchar('event_id', { length: 120 }).notNull(),
    deliveryId: varchar('delivery_id', { length: 120 }).notNull(),
    sourceApp: varchar('source_app', { length: 128 }).notNull(),
    eventKey: varchar('event_key', { length: 128 }).notNull(),
    version: integer('version').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    payload: jsonb('payload')
      .$type<Record<string, string | number | boolean>>()
      .notNull(),
    status: varchar('status', { length: 24 })
      .$type<PlatformEventInboxStatus>()
      .notNull()
      .default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextRetryAt: timestamp('next_retry_at', { withTimezone: true }),
    lastError: varchar('last_error', { length: 1000 }),
    dispatchedRunIds: jsonb('dispatched_run_ids')
      .$type<string[]>()
      .notNull()
      .default([]),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('platform_event_inbox_sub_event_uidx').on(
      table.subscriptionId,
      table.eventId,
    ),
    index('platform_event_inbox_status_retry_idx').on(
      table.status,
      table.nextRetryAt,
    ),
    index('platform_event_inbox_triple_idx').on(
      table.sourceApp,
      table.eventKey,
      table.version,
    ),
  ],
);
