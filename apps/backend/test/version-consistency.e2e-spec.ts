import 'reflect-metadata';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { and, eq, sql, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as schema from '../src/common/database/schema.js';
import {
  workflowTriggers,
  workflowVersions,
  workflows,
  type TriggerType,
} from '../src/common/database/schema.js';
import type { Database } from '../src/common/database/database.module.js';
import type { ConductorAdapter } from '../src/integrations/conductor/conductor.adapter.js';
import type { WorkbenchUserIdentity } from '../src/integrations/workbench/workbench.port.js';
import { WorkflowsService } from '../src/workflows/workflows.service.js';

const databaseUrl = process.env.WORKFLOW_TEST_DATABASE_URL;

type WorkflowDefinition = {
  name: string;
  version: number;
};

class IsolatedConductorStub {
  readonly registered: WorkflowDefinition[] = [];
  private readonly latestVersion = new Map<string, number>();
  dropNextReceipt = false;

  async getWorkflowDefinition(name: string, version: number) {
    return this.registered.find(
      (item) => item.name === name && item.version === version,
    );
  }

  async ensureTaskDef(): Promise<void> {}

  async registerWorkflow(definition: WorkflowDefinition): Promise<void> {
    this.registered.push(definition);
    this.latestVersion.set(
      definition.name,
      Math.max(
        this.latestVersion.get(definition.name) ?? 0,
        definition.version,
      ),
    );
    if (this.dropNextReceipt) {
      this.dropNextReceipt = false;
      throw new Error(
        'test: Conductor stored definition but response was lost',
      );
    }
  }

  async getWorkflowDefinitionVersion(name: string): Promise<number | null> {
    return this.latestVersion.get(name) ?? null;
  }
}

const identity: WorkbenchUserIdentity = {
  userId: 'version-consistency-test',
  username: 'version-test',
  roles: ['member'],
  authSource: 'gateway_hmac',
};

function makeDraft(fieldName: string) {
  return {
    canvas: {
      nodes: [
        {
          id: 'start',
          kind: 'start' as const,
          label: '开始',
          position: { x: 0, y: 0 },
        },
        {
          id: 'agent',
          kind: 'agent' as const,
          label: '处理',
          position: { x: 160, y: 0 },
        },
        {
          id: 'end',
          kind: 'end' as const,
          label: '结束',
          position: { x: 320, y: 0 },
        },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'agent' },
        { id: 'e2', source: 'agent', target: 'end' },
      ],
    },
    business: {
      nodes: {
        start: {
          kind: 'start' as const,
          inputSchema: [
            { name: fieldName, type: 'string' as const, required: true },
          ],
        },
        agent: {
          kind: 'agent' as const,
          agentCode: 'version-test-agent',
          instruction: '处理输入',
          outputSchema: [{ name: 'result', type: 'string' as const }],
        },
        end: {
          kind: 'end' as const,
          outputs: [],
        },
      },
    },
  };
}

describe.skipIf(!databaseUrl)(
  'workflow version consistency (isolated PostgreSQL)',
  () => {
    let client: Sql | undefined;
    let db: Database;
    const workflowIds: string[] = [];

    beforeAll(async () => {
      client = postgres(databaseUrl!, { max: 8, connect_timeout: 5 });
      db = drizzle(client, { schema });
      // The test URL must point to a separately migrated, empty database.
      await db.select({ id: workflows.id }).from(workflows).limit(0);
      await db
        .select({ version: workflowVersions.version })
        .from(workflowVersions)
        .limit(0);
      await db
        .select({ id: workflowTriggers.id })
        .from(workflowTriggers)
        .limit(0);
      const [existing] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(workflows);
      if (existing.count !== 0) {
        throw new Error(
          'WORKFLOW_TEST_DATABASE_URL must point to an empty test database',
        );
      }
    }, 15_000);

    afterAll(async () => {
      if (db && workflowIds.length > 0) {
        await db
          .delete(workflowTriggers)
          .where(inArray(workflowTriggers.workflowId, workflowIds));
        await db
          .delete(workflowVersions)
          .where(inArray(workflowVersions.workflowId, workflowIds));
        await db.delete(workflows).where(inArray(workflows.id, workflowIds));
      }
      if (client) await client.end({ timeout: 5 });
    }, 15_000);

    async function createWorkflow(
      name: string,
      field: string,
      service: WorkflowsService,
    ): Promise<string> {
      const workflow = await service.create(
        { name, ...makeDraft(field) },
        identity,
      );
      workflowIds.push(workflow.id);
      return workflow.id;
    }

    it('rejects stale drafts, serializes parallel publishes, compares rollback snapshots, and safely retries an orphaned engine version', async () => {
      const conductor = new IsolatedConductorStub();
      const service = new WorkflowsService(
        db,
        conductor as unknown as ConductorAdapter,
      );

      const concurrentId = await createWorkflow(
        '并发版本测试',
        'first',
        service,
      );
      const initial = await service.get(concurrentId, identity);
      const saves = await Promise.allSettled([
        service.saveDraft(
          concurrentId,
          {
            ...makeDraft('left'),
            expectedDraftRevision: initial.draftRevision,
          },
          identity,
        ),
        service.saveDraft(
          concurrentId,
          {
            ...makeDraft('right'),
            expectedDraftRevision: initial.draftRevision,
          },
          identity,
        ),
      ]);
      expect(
        saves.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      expect(
        saves.filter((result) => result.status === 'rejected'),
      ).toHaveLength(1);
      const afterSave = await service.get(concurrentId, identity);
      expect(afterSave.draftRevision).toBe(initial.draftRevision + 1);
      await expect(
        service.publish(concurrentId, identity, {
          expectedDraftRevision: initial.draftRevision,
        }),
      ).rejects.toBeInstanceOf(ConflictException);

      const concurrentPublishes = await Promise.all([
        service.publish(concurrentId, identity, {
          expectedDraftRevision: afterSave.draftRevision,
        }),
        service.publish(concurrentId, identity, {
          expectedDraftRevision: afterSave.draftRevision,
        }),
      ]);
      expect(
        concurrentPublishes
          .map((result) => result.version)
          .sort((a, b) => a - b),
      ).toEqual([1, 2]);
      expect(
        (await service.listVersions(concurrentId, identity)).map(
          (item) => item.version,
        ),
      ).toEqual([2, 1]);

      const rollbackId = await createWorkflow(
        '回滚快照测试',
        'orderId',
        service,
      );
      const first = await service.publish(rollbackId, identity, {
        versionLabel: '1.0.0',
      });
      const draftAfterFirst = await service.get(rollbackId, identity);
      await service.saveDraft(
        rollbackId,
        {
          ...makeDraft('region'),
          expectedDraftRevision: draftAfterFirst.draftRevision,
        },
        identity,
      );
      await service.publish(rollbackId, identity, { versionLabel: '1.1.0' });
      const rolledBack = await service.rollback(
        rollbackId,
        String(first.version),
        identity,
      );
      expect(
        rolledBack.publishedInputSchema?.map((field) => field.name),
      ).toEqual(['orderId']);
      expect(rolledBack.hasUnpublishedChanges).toBe(true);
      expect(
        (await service.get(rollbackId, identity)).business.nodes.start,
      ).toMatchObject({
        inputSchema: [{ name: 'region' }],
      });

      const triggerId = await createWorkflow(
        '启用触发器兼容测试',
        'orderId',
        service,
      );
      await service.publish(triggerId, identity);
      await db.insert(workflowTriggers).values({
        workflowId: triggerId,
        name: '订单定时触发',
        type: 'schedule' satisfies TriggerType,
        config: {
          cronExpression: '0 * * * *',
          staticInput: { orderId: 'A-1' },
        },
        enabled: true,
      });
      const triggerDraft = await service.get(triggerId, identity);
      await service.saveDraft(
        triggerId,
        {
          ...makeDraft('region'),
          expectedDraftRevision: triggerDraft.draftRevision,
        },
        identity,
      );
      await expect(service.publish(triggerId, identity)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect((await service.get(triggerId, identity)).publishedVersion).toBe(1);

      const retryId = await createWorkflow(
        '引擎注册后重试测试',
        'requestId',
        service,
      );
      const retryConductor = new IsolatedConductorStub();
      const retryingService = new WorkflowsService(
        db,
        retryConductor as unknown as ConductorAdapter,
      );
      retryConductor.dropNextReceipt = true;
      await expect(retryingService.publish(retryId, identity)).rejects.toThrow(
        'response was lost',
      );
      // 第一尝试已在引擎登记 v1 但回执丢失、没有本地提交；重试必须跳过 v1。
      const retryResult = await retryingService.publish(retryId, identity);
      expect(
        retryConductor.registered.map((definition) => definition.version),
      ).toEqual([1, 2]);
      expect(retryResult.version).toBe(2);
      const [stored] = await db
        .select({ version: workflowVersions.version })
        .from(workflowVersions)
        .where(
          and(
            eq(workflowVersions.workflowId, retryId),
            eq(workflowVersions.version, 2),
          ),
        );
      expect(stored?.version).toBe(2);
    }, 30_000);
  },
);
