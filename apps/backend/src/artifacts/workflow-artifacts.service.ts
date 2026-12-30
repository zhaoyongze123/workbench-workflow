import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { actionFiles } from '@basilos-ai/workbench-sdk';
import { createHash, randomBytes } from 'node:crypto';
import type { Readable } from 'node:stream';
import { and, asc, eq, inArray, lt } from 'drizzle-orm';
import { DATABASE, type Database } from '../common/database/database.module.js';
import {
  workflowArtifacts,
  workflowRuns,
  workflows,
} from '../common/database/schema.js';
import {
  WORKBENCH_PORT,
  type AgentCallerContext,
  type WorkbenchPort,
  type WorkbenchUserIdentity,
} from '../integrations/workbench/workbench.port.js';
import {
  ARTIFACT_STORAGE_PORT,
  LocalArtifactStorage,
  type ArtifactStoragePort,
} from './artifact-storage.js';

export const MAX_ARTIFACT_FILES = 15;
export const MAX_ARTIFACT_TOTAL_BYTES = 104_857_600; // 100 MiB
export const MAX_IMAGE_BYTES = 52_428_800; // 50 MiB
const DEFAULT_RETENTION_DAYS = 30;
const SIGNED_URL_TTL_SECONDS = 300;
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

export interface ArchivedArtifactRef {
  ref: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  sourceNodeId: string;
  sourceOutputId?: string | null;
  label?: string | null;
  createdAt?: string;
}

export interface UploadedMultipartFile {
  originalname: string;
  mimetype?: string;
  size?: number;
  buffer: Buffer;
}

export function sanitizeArtifactFileName(rawName: string | undefined): string {
  const base = (rawName ?? '')
    .split(/[\\/]/)
    .pop()
    ?.replace(/[\x00-\x1f\x7f]/g, '')
    .trim();
  if (!base || base === '.' || base === '..') {
    return 'artifact.bin';
  }
  if (base.length <= 255) {
    return base;
  }
  const extIdx = base.lastIndexOf('.');
  if (extIdx > 0 && extIdx >= base.length - 20) {
    const ext = base.slice(extIdx);
    return `${base.slice(0, 255 - ext.length)}${ext}`;
  }
  return base.slice(0, 255);
}

function normalizeMimeType(rawMime: string | undefined): string {
  const trimmed = (rawMime ?? '').split(';')[0]?.trim().toLowerCase();
  if (
    trimmed &&
    trimmed.length <= 255 &&
    /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(trimmed)
  ) {
    return trimmed;
  }
  return 'application/octet-stream';
}

function newArtifactRef(): string {
  return `art_${randomBytes(16).toString('hex')}`;
}

async function readResponseBufferWithLimit(
  response: Response,
  maxBytes: number,
): Promise<Buffer> {
  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.byteLength === 0 || buf.byteLength > maxBytes) {
      throw new Error(`产物文件大小超出允许范围 (1..${maxBytes} bytes)`);
    }
    return buf;
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        throw new Error(`产物文件超过单批/单文件上限 ${maxBytes} bytes`);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0) {
    throw new Error('产物文件为空');
  }
  return Buffer.concat(chunks, total);
}

@Injectable()
export class WorkflowArtifactsService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(WorkflowArtifactsService.name);
  private cleanupTimer?: NodeJS.Timeout;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ARTIFACT_STORAGE_PORT)
    private readonly storage: ArtifactStoragePort,
    private readonly config: ConfigService,
    @Optional()
    @Inject(WORKBENCH_PORT)
    private readonly workbench?: WorkbenchPort,
  ) {}

  private get retentionDays(): number {
    const raw = Number(
      this.config.get<string>('ARTIFACT_RETENTION_DAYS') ??
        String(DEFAULT_RETENTION_DAYS),
    );
    return Number.isInteger(raw) && raw >= 1 ? Math.min(raw, 365) : DEFAULT_RETENTION_DAYS;
  }

  onApplicationBootstrap(): void {
    const disabled =
      (this.config.get<string>('ARTIFACT_CLEANUP_DISABLED') ?? 'false')
        .trim()
        .toLowerCase() === 'true';
    if (disabled) return;
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpiredArtifacts().catch((err) => {
        this.logger.warn(
          `清理过期产物失败: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }, CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref();
  }

  onApplicationShutdown(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = undefined;
    }
  }

  /**
   * 上游 Agent 节点完成后自动将平台产物归档至 Workflow 自管对象存储，返回无凭证 ref 摘要。
   */
  async archiveRunOutputs(params: {
    conductorWorkflowId?: string;
    conductorTaskId?: string;
    nodeId?: string;
    remoteRunId?: string;
    caller?: AgentCallerContext;
  }): Promise<ArchivedArtifactRef[]> {
    if (
      !params.remoteRunId ||
      !params.conductorWorkflowId ||
      !this.workbench?.listExecutionOutputs ||
      !this.workbench?.downloadOutput
    ) {
      return [];
    }

    const [runMeta] = await this.db
      .select({
        runId: workflowRuns.id,
        workflowId: workflowRuns.workflowId,
        ownerUserId: workflows.ownerUserId,
      })
      .from(workflowRuns)
      .innerJoin(workflows, eq(workflowRuns.workflowId, workflows.id))
      .where(eq(workflowRuns.conductorWorkflowId, params.conductorWorkflowId))
      .limit(1);

    if (!runMeta) return [];

    let page;
    try {
      page = await this.workbench.listExecutionOutputs(
        params.remoteRunId,
        { limit: MAX_ARTIFACT_FILES },
        params.caller,
      );
    } catch {
      return [];
    }
    if (!page.items.length) return [];

    const existingRows = await this.db
      .select()
      .from(workflowArtifacts)
      .where(eq(workflowArtifacts.runId, runMeta.runId));
    const existingByOutputId = new Map<
      string,
      typeof workflowArtifacts.$inferSelect
    >();
    for (const row of existingRows) {
      if (row.sourceOutputId) {
        existingByOutputId.set(row.sourceOutputId, row);
      }
    }

    const archived: ArchivedArtifactRef[] = [];
    let batchBytes = 0;

    for (const item of page.items.slice(0, MAX_ARTIFACT_FILES)) {
      const reused = existingByOutputId.get(item.outputId);
      if (reused && reused.expiresAt.getTime() > Date.now()) {
        archived.push(toArchivedRef(reused));
        batchBytes += reused.sizeBytes;
        continue;
      }

      if (
        item.sizeBytes !== undefined &&
        (item.sizeBytes <= 0 ||
          batchBytes + item.sizeBytes > MAX_ARTIFACT_TOTAL_BYTES)
      ) {
        this.logger.warn(
          `跳过超出大小限制的产物归档 outputId=${item.outputId} size=${item.sizeBytes}`,
        );
        continue;
      }

      try {
        const download = await this.workbench.downloadOutput(
          item.outputId,
          undefined,
          params.caller,
        );
        const remaining = MAX_ARTIFACT_TOTAL_BYTES - batchBytes;
        if (remaining <= 0) break;
        const mimeType = normalizeMimeType(download.mimeType || item.mimeType);
        const maxSingle = mimeType.startsWith('image/')
          ? Math.min(remaining, MAX_IMAGE_BYTES)
          : remaining;
        const buf = await readResponseBufferWithLimit(
          download.response,
          maxSingle,
        );
        const fileName = sanitizeArtifactFileName(
          download.fileName || item.name,
        );
        const sha256 = createHash('sha256').update(buf).digest('hex');
        const ref = newArtifactRef();
        const objectKey = `workflows/${runMeta.workflowId}/${runMeta.runId}/${ref}/${fileName}`;
        const expiresAt = new Date(
          Date.now() + this.retentionDays * 24 * 60 * 60 * 1000,
        );

        await this.storage.putObject({
          objectKey,
          body: buf,
          mimeType,
        });

        const [saved] = await this.db
          .insert(workflowArtifacts)
          .values({
            ref,
            workflowId: runMeta.workflowId,
            runId: runMeta.runId,
            conductorWorkflowId: params.conductorWorkflowId,
            conductorTaskId: params.conductorTaskId ?? null,
            sourceNodeId: params.nodeId ?? '',
            sourceOutputId: item.outputId,
            ownerUserId: runMeta.ownerUserId,
            storageDriver: this.storage.driver,
            objectKey,
            fileName,
            mimeType,
            sizeBytes: buf.byteLength,
            sha256,
            expiresAt,
          })
          .onConflictDoNothing()
          .returning();

        const record =
          saved ??
          (
            await this.db
              .select()
              .from(workflowArtifacts)
              .where(
                and(
                  eq(workflowArtifacts.runId, runMeta.runId),
                  eq(workflowArtifacts.sourceOutputId, item.outputId),
                ),
              )
              .limit(1)
          )[0];

        if (record) {
          archived.push(toArchivedRef(record));
          batchBytes += record.sizeBytes;
        }
      } catch (error) {
        this.logger.warn(
          `归档远端产物失败 outputId=${item.outputId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    return archived;
  }

  /**
   * 开放 Action：`workflow.uploadArtifact`（multipart/form-data 上传文件原件至 Workflow 存储）。
   */
  async uploadArtifactsFromAction(params: {
    files: UploadedMultipartFile[];
    runId?: string;
    workflowId?: string;
    nodeId?: string;
    label?: string;
    actorUserId?: string;
  }): Promise<{ artifacts: ArchivedArtifactRef[] }> {
    if (!params.actorUserId) {
      throw new ForbiddenException({
        code: 'WORKFLOW_USER_IDENTITY_REQUIRED',
        message: '上传产物需要有效的用户委托身份',
      });
    }
    if (!params.files || params.files.length === 0) {
      throw new BadRequestException({
        code: 'MISSING_UPLOAD_FILES',
        message: '请至少上传 1 个非空文件',
      });
    }
    if (params.files.length > MAX_ARTIFACT_FILES) {
      throw new BadRequestException({
        code: 'TOO_MANY_UPLOAD_FILES',
        message: `单次最多上传 ${MAX_ARTIFACT_FILES} 个文件`,
      });
    }

    const totalBytes = params.files.reduce(
      (sum, f) => sum + (f.buffer?.byteLength ?? 0),
      0,
    );
    if (totalBytes <= 0 || totalBytes > MAX_ARTIFACT_TOTAL_BYTES) {
      throw new BadRequestException({
        code: 'INVALID_UPLOAD_SIZE',
        message: '上传文件总大小必须大于 0 且不超过 100 MiB',
      });
    }

    for (const file of params.files) {
      const len = file.buffer?.byteLength ?? 0;
      if (len <= 0) {
        throw new BadRequestException({
          code: 'EMPTY_UPLOAD_FILE',
          message: `文件 ${file.originalname || 'unknown'} 不能为空`,
        });
      }
      const mime = normalizeMimeType(file.mimetype);
      if (mime.startsWith('image/') && len > MAX_IMAGE_BYTES) {
        throw new BadRequestException({
          code: 'IMAGE_TOO_LARGE',
          message: `图片 ${file.originalname || 'image'} 超过 50 MiB 上限`,
        });
      }
    }

    const resolved = await this.resolveOwnedTarget({
      runId: params.runId?.trim() || undefined,
      workflowId: params.workflowId?.trim() || undefined,
      actorUserId: params.actorUserId,
    });

    const label = params.label?.trim().slice(0, 120) || null;
    const nodeId = params.nodeId?.trim().slice(0, 120) || '';
    const expiresAt = new Date(
      Date.now() + this.retentionDays * 24 * 60 * 60 * 1000,
    );
    const savedList: ArchivedArtifactRef[] = [];

    for (const file of params.files) {
      const fileName = sanitizeArtifactFileName(file.originalname);
      const mimeType = normalizeMimeType(file.mimetype);
      const sha256 = createHash('sha256').update(file.buffer).digest('hex');
      const ref = newArtifactRef();
      const scopeFolder = resolved.runId ?? 'manual';
      const objectKey = `workflows/${resolved.workflowId}/${scopeFolder}/${ref}/${fileName}`;

      await this.storage.putObject({
        objectKey,
        body: file.buffer,
        mimeType,
      });

      const [saved] = await this.db
        .insert(workflowArtifacts)
        .values({
          ref,
          workflowId: resolved.workflowId,
          runId: resolved.runId,
          conductorWorkflowId: resolved.conductorWorkflowId,
          sourceNodeId: nodeId,
          ownerUserId: resolved.ownerUserId,
          label,
          storageDriver: this.storage.driver,
          objectKey,
          fileName,
          mimeType,
          sizeBytes: file.buffer.byteLength,
          sha256,
          expiresAt,
        })
        .returning();

      savedList.push(toArchivedRef(saved));
    }

    return { artifacts: savedList };
  }

  /**
   * 开放 Action：`workflow.fetchArtifact`（返回顶层 workbench_files_v1 协议，使 Workbench Runtime 将原件下载至下游沙箱）。
   */
  async fetchArtifactsForAction(params: {
    refs: string[];
    actorUserId?: string;
  }) {
    if (!params.actorUserId) {
      throw new ForbiddenException({
        code: 'WORKFLOW_USER_IDENTITY_REQUIRED',
        message: '读取文件产物需要有效的用户委托身份',
      });
    }
    const normalizedRefs = Array.from(
      new Set(
        (params.refs ?? []).map((r) => r.trim()).filter((r) => r.length > 0),
      ),
    );
    if (
      normalizedRefs.length === 0 ||
      normalizedRefs.length > MAX_ARTIFACT_FILES
    ) {
      throw new BadRequestException({
        code: 'INVALID_ARTIFACT_REFS',
        message: `请提供 1 至 ${MAX_ARTIFACT_FILES} 个有效产物引用 ref`,
      });
    }

    const rows = await this.db
      .select({
        artifact: workflowArtifacts,
        workflowOwnerUserId: workflows.ownerUserId,
      })
      .from(workflowArtifacts)
      .innerJoin(workflows, eq(workflowArtifacts.workflowId, workflows.id))
      .where(inArray(workflowArtifacts.ref, normalizedRefs));

    const byRef = new Map(rows.map((r) => [r.artifact.ref, r]));
    const now = Date.now();
    let totalBytes = 0;

    const orderedRecords: Array<typeof workflowArtifacts.$inferSelect> = [];
    for (const ref of normalizedRefs) {
      const entry = byRef.get(ref);
      if (!entry) {
        throw new NotFoundException(`未找到产物引用 ${ref}`);
      }
      const { artifact, workflowOwnerUserId } = entry;
      const isOwner =
        artifact.ownerUserId === params.actorUserId ||
        workflowOwnerUserId === params.actorUserId;
      if (!isOwner) {
        throw new ForbiddenException({
          code: 'ARTIFACT_FORBIDDEN',
          message: `当前用户无权读取产物 ${ref}`,
        });
      }
      if (artifact.expiresAt.getTime() <= now) {
        throw new NotFoundException(`产物 ${ref} 已过期并停止提供读取`);
      }
      totalBytes += artifact.sizeBytes;
      if (totalBytes > MAX_ARTIFACT_TOTAL_BYTES) {
        throw new BadRequestException({
          code: 'ARTIFACT_BATCH_TOO_LARGE',
          message: '单次拉取的文件总大小超过 100 MiB 上限，请分批拉取',
        });
      }
      orderedRecords.push(artifact);
    }

    const downloadFiles = await Promise.all(
      orderedRecords.map(async (artifact) => ({
        url: await this.storage.getSignedDownloadUrl({
          ref: artifact.ref,
          objectKey: artifact.objectKey,
          fileName: artifact.fileName,
          mimeType: artifact.mimeType,
          expiresInSeconds: SIGNED_URL_TTL_SECONDS,
        }),
        fileName: sanitizeArtifactFileName(artifact.fileName),
        mimeType: normalizeMimeType(artifact.mimeType),
        sizeBytes: artifact.sizeBytes,
        sha256: artifact.sha256,
      })),
    );

    // 严格遵守协议：data 中不包含任何 URL 或凭证
    return actionFiles(
      {
        artifacts: orderedRecords.map((artifact) => toArchivedRef(artifact)),
      },
      downloadFiles,
    );
  }

  /**
   * 公开签名下载（专供 Workbench Runtime 拉取 local 驱动存储的文件原件）。
   */
  async openPublicSignedDownload(
    ref: string,
    expRaw: string | undefined,
    sig: string | undefined,
  ): Promise<{
    stream: Readable;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
  }> {
    if (!(this.storage instanceof LocalArtifactStorage)) {
      throw new NotFoundException('当前存储驱动不提供本地代理下载');
    }
    const exp = Number(expRaw);
    if (!sig || !this.storage.verifyDownloadSignature(ref, exp, sig)) {
      throw new ForbiddenException('下载签名无效或已过期');
    }

    const [artifact] = await this.db
      .select()
      .from(workflowArtifacts)
      .where(eq(workflowArtifacts.ref, ref))
      .limit(1);
    if (!artifact || artifact.expiresAt.getTime() <= Date.now()) {
      throw new NotFoundException('产物不存在或已过期');
    }

    const stream = await this.storage.getObjectStream(artifact.objectKey);
    return {
      stream,
      fileName: sanitizeArtifactFileName(artifact.fileName),
      mimeType: normalizeMimeType(artifact.mimeType),
      sizeBytes: artifact.sizeBytes,
      sha256: artifact.sha256,
    };
  }

  async listArtifactsForRun(
    runId: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<{ items: ArchivedArtifactRef[] }> {
    const [run] = await this.db
      .select({
        runId: workflowRuns.id,
        ownerUserId: workflows.ownerUserId,
      })
      .from(workflowRuns)
      .innerJoin(workflows, eq(workflowRuns.workflowId, workflows.id))
      .where(eq(workflowRuns.id, runId))
      .limit(1);
    if (!run) {
      throw new NotFoundException(`运行 ${runId} 不存在`);
    }
    if (currentUser && run.ownerUserId && run.ownerUserId !== currentUser.userId) {
      throw new ForbiddenException('无权查看该运行的归档产物');
    }

    const rows = await this.db
      .select()
      .from(workflowArtifacts)
      .where(eq(workflowArtifacts.runId, runId))
      .orderBy(asc(workflowArtifacts.createdAt));

    return {
      items: rows
        .filter((r) => r.expiresAt.getTime() > Date.now())
        .map(toArchivedRef),
    };
  }

  async openAuthenticatedDownload(
    ref: string,
    currentUser?: WorkbenchUserIdentity,
  ): Promise<{
    stream: Readable;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
  }> {
    const [row] = await this.db
      .select({
        artifact: workflowArtifacts,
        workflowOwnerUserId: workflows.ownerUserId,
      })
      .from(workflowArtifacts)
      .innerJoin(workflows, eq(workflowArtifacts.workflowId, workflows.id))
      .where(eq(workflowArtifacts.ref, ref))
      .limit(1);

    if (!row || row.artifact.expiresAt.getTime() <= Date.now()) {
      throw new NotFoundException('产物不存在或已过期');
    }
    if (
      currentUser &&
      row.artifact.ownerUserId !== currentUser.userId &&
      row.workflowOwnerUserId !== currentUser.userId
    ) {
      throw new ForbiddenException('无权下载该产物');
    }

    const stream = await this.storage.getObjectStream(row.artifact.objectKey);
    return {
      stream,
      fileName: sanitizeArtifactFileName(row.artifact.fileName),
      mimeType: normalizeMimeType(row.artifact.mimeType),
      sizeBytes: row.artifact.sizeBytes,
    };
  }

  async cleanupExpiredArtifacts(): Promise<number> {
    const expired = await this.db
      .select()
      .from(workflowArtifacts)
      .where(lt(workflowArtifacts.expiresAt, new Date()))
      .limit(100);

    let removed = 0;
    for (const item of expired) {
      await this.storage.deleteObject(item.objectKey).catch(() => {});
      await this.db
        .delete(workflowArtifacts)
        .where(eq(workflowArtifacts.ref, item.ref));
      removed += 1;
    }
    return removed;
  }

  private async resolveOwnedTarget(params: {
    runId?: string;
    workflowId?: string;
    actorUserId: string;
  }): Promise<{
    workflowId: string;
    runId: string | null;
    conductorWorkflowId: string | null;
    ownerUserId: string | null;
  }> {
    if (params.runId) {
      const [run] = await this.db
        .select({
          runId: workflowRuns.id,
          workflowId: workflowRuns.workflowId,
          conductorWorkflowId: workflowRuns.conductorWorkflowId,
          ownerUserId: workflows.ownerUserId,
        })
        .from(workflowRuns)
        .innerJoin(workflows, eq(workflowRuns.workflowId, workflows.id))
        .where(eq(workflowRuns.id, params.runId))
        .limit(1);
      if (!run) {
        throw new NotFoundException(`未找到运行记录 ${params.runId}`);
      }
      if (run.ownerUserId && run.ownerUserId !== params.actorUserId) {
        throw new ForbiddenException('当前用户无权向该运行上传产物');
      }
      return {
        workflowId: run.workflowId,
        runId: run.runId,
        conductorWorkflowId: run.conductorWorkflowId,
        ownerUserId: run.ownerUserId,
      };
    }

    if (params.workflowId) {
      const [workflow] = await this.db
        .select({
          id: workflows.id,
          ownerUserId: workflows.ownerUserId,
        })
        .from(workflows)
        .where(eq(workflows.id, params.workflowId))
        .limit(1);
      if (!workflow) {
        throw new NotFoundException(`未找到工作流 ${params.workflowId}`);
      }
      if (workflow.ownerUserId && workflow.ownerUserId !== params.actorUserId) {
        throw new ForbiddenException('当前用户无权向该工作流上传产物');
      }
      return {
        workflowId: workflow.id,
        runId: null,
        conductorWorkflowId: null,
        ownerUserId: workflow.ownerUserId,
      };
    }

    throw new BadRequestException({
      code: 'MISSING_TARGET_ID',
      message: '上传产物必须提供 runId 或 workflowId',
    });
  }
}

function toArchivedRef(
  row: typeof workflowArtifacts.$inferSelect,
): ArchivedArtifactRef {
  return {
    ref: row.ref,
    fileName: row.fileName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    sourceNodeId: row.sourceNodeId,
    ...(row.sourceOutputId ? { sourceOutputId: row.sourceOutputId } : {}),
    ...(row.label ? { label: row.label } : {}),
    createdAt: row.createdAt.toISOString(),
  };
}
