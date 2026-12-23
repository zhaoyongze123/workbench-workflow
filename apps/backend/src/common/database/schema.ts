import {
  integer,
  jsonb,
  pgTable,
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

/**
 * 工作流草稿与发布快照。
 * 草稿与正式版本严格分离：正式运行只读取 publishedSnapshot 与 publishedVersion。
 */
export const workflows = pgTable('workflows', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 200 }).notNull(),
  canvas: jsonb('canvas').$type<EditorCanvasDocument>().notNull(),
  businessConfig: jsonb('business_config').$type<WorkbenchBusinessConfig>().notNull(),
  draftRevision: integer('draft_revision').notNull().default(1),
  publishedVersion: integer('published_version'),
  publishedDefinition: jsonb('published_definition').$type<ConductorWorkflowDef>(),
  publishedSnapshot: jsonb('published_snapshot').$type<PublishedWorkflowSnapshot>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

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

/**
 * 运行元数据投影：只保存业务关联与 Conductor workflowId，
 * 运行状态与任务输入输出以 Conductor 为唯一事实源，实时查询不落库竞争状态。
 * kind/testNodeId 用于区分正式运行与草稿测试（测试使用独立 Conductor 定义，不影响发布版本）。
 */
export const workflowRuns = pgTable('workflow_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  workflowId: uuid('workflow_id')
    .notNull()
    .references(() => workflows.id),
  workflowVersion: integer('workflow_version').notNull(),
  kind: varchar('kind', { length: 16 })
    .$type<WorkflowRunKind>()
    .notNull()
    .default('production'),
  testNodeId: varchar('test_node_id', { length: 120 }),
  conductorWorkflowId: varchar('conductor_workflow_id', { length: 120 }).notNull(),
  input: jsonb('input').$type<Record<string, JsonValue>>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
