import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { WorkbenchPort } from '../integrations/workbench/workbench.port.js';
import type { ArtifactStoragePort } from './artifact-storage.js';
import { WorkflowArtifactsService } from './workflow-artifacts.service.js';

function createConfigMock(): ConfigService {
  return {
    get: () => undefined,
  } as unknown as ConfigService;
}

describe('WorkflowArtifactsService', () => {
  it('archiveRunOutputs 自动拉取平台产物落库并生成无凭证 ref，复用已归档项', async () => {
    const fileBuf = Buffer.from('excel-binary-data');
    const expectedSha = createHash('sha256').update(fileBuf).digest('hex');

    let selectCall = 0;
    const insertedRows: unknown[] = [];
    const db = {
      select: () => ({
        from: () => ({
          innerJoin: () => ({
            where: () => ({
              limit: async () => [
                {
                  runId: 'run-uuid-1',
                  workflowId: 'wf-uuid-1',
                  ownerUserId: 'user-1',
                },
              ],
            }),
          }),
          where: async () => {
            selectCall += 1;
            if (selectCall === 1) {
              return [
                {
                  ref: 'art_existing_1',
                  workflowId: 'wf-uuid-1',
                  runId: 'run-uuid-1',
                  sourceNodeId: 'collect',
                  sourceOutputId: 'out-1',
                  fileName: 'cached.csv',
                  mimeType: 'text/csv',
                  sizeBytes: 12,
                  sha256: 'a'.repeat(64),
                  expiresAt: new Date(Date.now() + 60_000),
                  createdAt: new Date(),
                },
              ];
            }
            return [];
          },
        }),
      }),
      insert: () => ({
        values: (val: unknown) => {
          insertedRows.push(val);
          return {
            onConflictDoNothing: () => ({
              returning: async () => [
                {
                  ...(val as Record<string, unknown>),
                  createdAt: new Date(),
                },
              ],
            }),
          };
        },
      }),
    };

    const storage = {
      driver: 'local' as const,
      putObject: vi.fn().mockResolvedValue(undefined),
      getObjectStream: vi.fn(),
      deleteObject: vi.fn(),
      getSignedDownloadUrl: vi.fn(),
    } as unknown as ArtifactStoragePort;

    const workbench = {
      listExecutionOutputs: vi.fn().mockResolvedValue({
        items: [
          { outputId: 'out-1', name: 'cached.csv', sizeBytes: 12 },
          { outputId: 'out-2', name: 'report.xlsx', sizeBytes: fileBuf.byteLength },
        ],
        nextCursor: null,
        hasMore: false,
      }),
      downloadOutput: vi.fn().mockResolvedValue({
        fileName: 'report.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        response: new Response(fileBuf),
      }),
    } as unknown as WorkbenchPort;

    const svc = new WorkflowArtifactsService(
      db as never,
      storage,
      createConfigMock(),
      workbench,
    );

    const archived = await svc.archiveRunOutputs({
      conductorWorkflowId: 'cwf-1',
      conductorTaskId: 'task-1',
      nodeId: 'collect',
      remoteRunId: '9001',
    });

    expect(archived).toHaveLength(2);
    expect(archived[0]).toMatchObject({
      ref: 'art_existing_1',
      fileName: 'cached.csv',
    });
    expect(archived[1]).toMatchObject({
      fileName: 'report.xlsx',
      sizeBytes: fileBuf.byteLength,
      sha256: expectedSha,
    });
    expect(workbench.downloadOutput).toHaveBeenCalledTimes(1);
    expect(storage.putObject).toHaveBeenCalledTimes(1);
    expect(insertedRows).toHaveLength(1);
  });

  it('fetchArtifactsForAction 返回 workbench_files_v1 且 data 中不包含任何 URL；越权与过期均拒绝', async () => {
    const validRow = {
      artifact: {
        ref: 'art_1',
        workflowId: 'wf-1',
        runId: 'run-1',
        sourceNodeId: 'node_a',
        sourceOutputId: null,
        ownerUserId: 'user-1',
        label: 'orders',
        storageDriver: 'local' as const,
        objectKey: 'workflows/wf-1/run-1/art_1/orders.xlsx',
        fileName: 'orders.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        sizeBytes: 1024,
        sha256: 'b'.repeat(64),
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
      },
      workflowOwnerUserId: 'user-1',
    };

    const db = {
      select: () => ({
        from: () => ({
          innerJoin: () => ({
            where: async () => [validRow],
          }),
        }),
      }),
    };
    const storage = {
      driver: 'local' as const,
      getSignedDownloadUrl: vi
        .fn()
        .mockResolvedValue(
          'https://macbook-pro.tail00ac63.ts.net/api/public/artifacts/art_1/download?exp=9999999999&sig=' +
            'c'.repeat(64),
        ),
    } as unknown as ArtifactStoragePort;

    const svc = new WorkflowArtifactsService(
      db as never,
      storage,
      createConfigMock(),
    );

    const envelope = await svc.fetchArtifactsForAction({
      refs: ['art_1'],
      actorUserId: 'user-1',
    });

    expect(envelope.resultKind).toBe('workbench_files_v1');
    expect(envelope.files).toHaveLength(1);
    expect(envelope.files[0]).toMatchObject({
      fileName: 'orders.xlsx',
      sizeBytes: 1024,
      sha256: 'b'.repeat(64),
    });
    expect(JSON.stringify(envelope.data)).not.toContain('https://');
    expect(JSON.stringify(envelope.data)).not.toContain('sig=');

    await expect(
      svc.fetchArtifactsForAction({
        refs: ['art_1'],
        actorUserId: 'other-user',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    validRow.artifact.expiresAt = new Date(Date.now() - 1000);
    await expect(
      svc.fetchArtifactsForAction({
        refs: ['art_1'],
        actorUserId: 'user-1',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('uploadArtifactsFromAction 校验归属、计算 sha256 并写入存储', async () => {
    const buf = Buffer.from('upload-content');
    const expectedSha = createHash('sha256').update(buf).digest('hex');

    const db = {
      select: () => ({
        from: () => ({
          innerJoin: () => ({
            where: () => ({
              limit: async () => [
                {
                  runId: 'run-1',
                  workflowId: 'wf-1',
                  conductorWorkflowId: 'cwf-1',
                  ownerUserId: 'user-1',
                },
              ],
            }),
          }),
        }),
      }),
      insert: () => ({
        values: (val: unknown) => ({
          returning: async () => [
            { ...(val as Record<string, unknown>), createdAt: new Date() },
          ],
        }),
      }),
    };
    const storage = {
      driver: 'local' as const,
      putObject: vi.fn().mockResolvedValue(undefined),
    } as unknown as ArtifactStoragePort;

    const svc = new WorkflowArtifactsService(
      db as never,
      storage,
      createConfigMock(),
    );

    const res = await svc.uploadArtifactsFromAction({
      files: [{ originalname: 'sub/result.xlsx', mimetype: 'application/octet-stream', buffer: buf }],
      runId: 'run-1',
      nodeId: 'node_a',
      label: 'settlement',
      actorUserId: 'user-1',
    });

    expect(res.artifacts).toHaveLength(1);
    expect(res.artifacts[0]).toMatchObject({
      fileName: 'result.xlsx',
      sizeBytes: buf.byteLength,
      sha256: expectedSha,
      label: 'settlement',
    });
    expect(storage.putObject).toHaveBeenCalledTimes(1);
  });
});
