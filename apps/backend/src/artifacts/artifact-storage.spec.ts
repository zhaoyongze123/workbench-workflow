import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LocalArtifactStorage,
  S3ArtifactStorage,
} from './artifact-storage.js';

describe('ArtifactStorage', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs) {
      await fs.rm(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('LocalArtifactStorage 支持写入、读取、删除并拦截路径穿越', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wf-art-'));
    tempDirs.push(dir);
    const storage = new LocalArtifactStorage(
      dir,
      'test-secret-123456',
      'https://workflow.example.com',
    );

    const payload = Buffer.from('hello-excel-bytes');
    await storage.putObject({
      objectKey: 'workflows/wf-1/run-1/art_1/report.xlsx',
      body: payload,
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });

    const stream = await storage.getObjectStream(
      'workflows/wf-1/run-1/art_1/report.xlsx',
    );
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.from(chunk));
    }
    expect(Buffer.concat(chunks).toString('utf8')).toBe('hello-excel-bytes');

    await expect(
      storage.putObject({
        objectKey: '../escape.txt',
        body: payload,
        mimeType: 'text/plain',
      }),
    ).rejects.toThrow();

    await storage.deleteObject('workflows/wf-1/run-1/art_1/report.xlsx');
    await expect(
      storage.getObjectStream('workflows/wf-1/run-1/art_1/report.xlsx'),
    ).rejects.toThrow();
  });

  it('LocalArtifactStorage 签发合法 HTTPS 短期签名 URL 并校验过期与篡改', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wf-art-'));
    tempDirs.push(dir);
    const storage = new LocalArtifactStorage(
      dir,
      'test-secret-123456',
      'https://macbook-pro.tail00ac63.ts.net/',
    );

    const urlStr = await storage.getSignedDownloadUrl({
      ref: 'art_abc123',
      objectKey: 'workflows/wf-1/run-1/art_abc123/orders.xlsx',
      fileName: 'orders.xlsx',
      mimeType: 'application/octet-stream',
      expiresInSeconds: 300,
    });
    const url = new URL(urlStr);
    expect(url.origin).toBe('https://macbook-pro.tail00ac63.ts.net');
    expect(url.pathname).toBe('/api/public/artifacts/art_abc123/download');

    const exp = Number(url.searchParams.get('exp'));
    const sig = url.searchParams.get('sig')!;
    expect(storage.verifyDownloadSignature('art_abc123', exp, sig)).toBe(true);
    expect(storage.verifyDownloadSignature('art_other', exp, sig)).toBe(false);
    expect(
      storage.verifyDownloadSignature(
        'art_abc123',
        Math.floor(Date.now() / 1000) - 10,
        sig,
      ),
    ).toBe(false);
  });

  it('S3ArtifactStorage 生成兼容阿里云 OSS 虚拟主机与 MinIO 路径样式的 SigV4 预签名 URL', async () => {
    const ossStorage = new S3ArtifactStorage({
      endpoint: 'https://oss-cn-shanghai.aliyuncs.com',
      bucket: 'my-workflow-bucket',
      region: 'cn-shanghai',
      accessKeyId: 'AKID_TEST',
      secretAccessKey: 'SECRET_TEST',
    });

    const ossUrl = new URL(
      await ossStorage.getSignedDownloadUrl({
        ref: 'art_1',
        objectKey: 'workflows/wf-1/orders.xlsx',
        fileName: 'orders.xlsx',
        mimeType: 'application/octet-stream',
        expiresInSeconds: 300,
      }),
    );
    expect(ossUrl.origin).toBe(
      'https://my-workflow-bucket.oss-cn-shanghai.aliyuncs.com',
    );
    expect(ossUrl.pathname).toBe('/workflows/wf-1/orders.xlsx');
    expect(ossUrl.searchParams.get('X-Amz-Algorithm')).toBe(
      'AWS4-HMAC-SHA256',
    );
    expect(ossUrl.searchParams.get('X-Amz-Signature')).toMatch(/^[a-f0-9]{64}$/);

    const minioStorage = new S3ArtifactStorage({
      endpoint: 'https://s3.example.com',
      bucket: 'wf-bucket',
      region: 'us-east-1',
      accessKeyId: 'AKID_TEST',
      secretAccessKey: 'SECRET_TEST',
      forcePathStyle: true,
    });
    const minioUrl = new URL(
      await minioStorage.getSignedDownloadUrl({
        ref: 'art_2',
        objectKey: 'workflows/wf-1/report.pdf',
        fileName: 'report.pdf',
        mimeType: 'application/pdf',
      }),
    );
    expect(minioUrl.origin).toBe('https://s3.example.com');
    expect(minioUrl.pathname).toBe('/wf-bucket/workflows/wf-1/report.pdf');
  });
});
