import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createHash,
  createHmac,
  timingSafeEqual,
} from 'node:crypto';
import { createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { Readable } from 'node:stream';

export const ARTIFACT_STORAGE_PORT = Symbol('ARTIFACT_STORAGE_PORT');

export type ArtifactDriver = 'local' | 's3';

export interface ArtifactPutInput {
  objectKey: string;
  body: Buffer;
  mimeType: string;
}

export interface ArtifactDownloadUrlInput {
  ref: string;
  objectKey: string;
  fileName: string;
  mimeType: string;
  expiresInSeconds?: number;
}

export interface ArtifactStoragePort {
  readonly driver: ArtifactDriver;
  putObject(input: ArtifactPutInput): Promise<void>;
  getObjectStream(objectKey: string): Promise<Readable>;
  deleteObject(objectKey: string): Promise<void>;
  getSignedDownloadUrl(input: ArtifactDownloadUrlInput): Promise<string>;
}

function assertValidHttpsUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new InternalServerErrorException(
      '产物公网下载域名配置不合法，无法生成 HTTPS 下载地址',
    );
  }
  if (
    parsed.protocol !== 'https:' ||
    !parsed.hostname ||
    parsed.port ||
    /^[0-9.]+$/.test(parsed.hostname) ||
    parsed.hostname.includes(':')
  ) {
    throw new InternalServerErrorException(
      '产物下载 URL 必须为不带端口的公网 HTTPS 域名（符合 Workbench 附件白名单协议）',
    );
  }
  return parsed.origin + (parsed.pathname === '/' ? '' : parsed.pathname);
}

function normalizeObjectKey(rawKey: string): string {
  const cleaned = rawKey.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = cleaned.split('/').filter(Boolean);
  if (
    parts.length === 0 ||
    parts.some((p) => p === '.' || p === '..' || /[\x00-\x1f\x7f]/.test(p))
  ) {
    throw new Error(`非法对象键: ${rawKey}`);
  }
  return parts.join('/');
}

/**
 * 本地磁盘产物存储（默认开发/联调驱动）：
 * - 存储于 ARTIFACT_LOCAL_DIR（默认 data/artifacts），防止路径穿越；
 * - 签发基于 HMAC-SHA256 的短期公网 HTTPS 下载 URL（/api/public/artifacts/:ref/download）。
 */
export class LocalArtifactStorage implements ArtifactStoragePort {
  readonly driver = 'local' as const;
  private readonly rootDir: string;

  constructor(
    rootDir: string,
    private readonly signingSecret: string,
    private readonly publicBaseUrl?: string,
  ) {
    this.rootDir = path.resolve(rootDir);
  }

  private resolveSafePath(objectKey: string): string {
    const normalized = normalizeObjectKey(objectKey);
    const target = path.resolve(this.rootDir, normalized);
    if (
      target !== this.rootDir &&
      !target.startsWith(this.rootDir + path.sep)
    ) {
      throw new Error(`非法存储路径: ${objectKey}`);
    }
    return target;
  }

  async putObject(input: ArtifactPutInput): Promise<void> {
    const target = this.resolveSafePath(input.objectKey);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, input.body);
  }

  async getObjectStream(objectKey: string): Promise<Readable> {
    const target = this.resolveSafePath(objectKey);
    await fs.access(target);
    return createReadStream(target);
  }

  async deleteObject(objectKey: string): Promise<void> {
    const target = this.resolveSafePath(objectKey);
    await fs.rm(target, { force: true });
  }

  async getSignedDownloadUrl(
    input: ArtifactDownloadUrlInput,
  ): Promise<string> {
    if (!this.publicBaseUrl) {
      throw new InternalServerErrorException(
        '未配置 ARTIFACT_PUBLIC_BASE_URL（或 WORKBENCH_PUBLIC_ORIGIN），无法生成文件原件下载链接',
      );
    }
    const baseUrl = assertValidHttpsUrl(this.publicBaseUrl);
    const ttl = Math.max(10, Math.min(input.expiresInSeconds ?? 300, 3600));
    const exp = Math.floor(Date.now() / 1000) + ttl;
    const sig = this.signDownload(input.ref, exp);
    return `${baseUrl}/api/public/artifacts/${encodeURIComponent(input.ref)}/download?exp=${exp}&sig=${sig}`;
  }

  signDownload(ref: string, expUnixSec: number): string {
    return createHmac('sha256', this.signingSecret)
      .update(`${ref}\n${expUnixSec}`)
      .digest('hex');
  }

  verifyDownloadSignature(
    ref: string,
    expUnixSec: number,
    sigHex: string,
  ): boolean {
    if (
      !Number.isSafeInteger(expUnixSec) ||
      expUnixSec <= Math.floor(Date.now() / 1000) ||
      !/^[a-f0-9]{64}$/i.test(sigHex)
    ) {
      return false;
    }
    const expected = Buffer.from(this.signDownload(ref, expUnixSec), 'utf8');
    const actual = Buffer.from(sigHex.toLowerCase(), 'utf8');
    return (
      expected.length === actual.length && timingSafeEqual(expected, actual)
    );
  }
}

export interface S3StorageConfig {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
  publicBaseUrl?: string;
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodeS3Path(key: string): string {
  return normalizeObjectKey(key)
    .split('/')
    .map((segment) => encodeRfc3986(segment))
    .join('/');
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

/**
 * S3 兼容对象存储驱动（原生兼容阿里云 OSS S3 兼容接口、MinIO、AWS S3）：
 * 仅使用 Node 内置 crypto + fetch 实现 AWS SigV4 请求签名与预签名下载 URL，不引入重型 SDK。
 */
export class S3ArtifactStorage implements ArtifactStoragePort {
  readonly driver = 's3' as const;
  private readonly endpointUrl: URL;
  private readonly forcePathStyle: boolean;

  constructor(private readonly cfg: S3StorageConfig) {
    this.endpointUrl = new URL(cfg.endpoint.trim());
    this.forcePathStyle = cfg.forcePathStyle ?? false;
  }

  private buildObjectTarget(objectKey: string, baseOverride?: string): {
    url: URL;
    host: string;
    canonicalUri: string;
  } {
    const base = baseOverride ? new URL(baseOverride) : this.endpointUrl;
    const encodedKey = encodeS3Path(objectKey);
    const basePrefix =
      base.pathname && base.pathname !== '/'
        ? base.pathname.replace(/\/+$/, '')
        : '';

    if (this.forcePathStyle) {
      const canonicalUri = `${basePrefix}/${encodeRfc3986(this.cfg.bucket)}/${encodedKey}`;
      const url = new URL(`${base.origin}${canonicalUri}`);
      return { url, host: url.host, canonicalUri };
    }

    const host = `${this.cfg.bucket}.${base.host}`;
    const canonicalUri = `${basePrefix}/${encodedKey}`;
    const url = new URL(`${base.protocol}//${host}${canonicalUri}`);
    return { url, host, canonicalUri };
  }

  private signHeaders(params: {
    method: 'PUT' | 'GET' | 'DELETE';
    objectKey: string;
    payloadHash: string;
    extraHeaders?: Record<string, string>;
  }): { url: string; headers: Record<string, string> } {
    const { url, host, canonicalUri } = this.buildObjectTarget(params.objectKey);
    const { amzDate, dateStamp } = formatAmzDate(new Date());
    const headers: Record<string, string> = {
      host,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': params.payloadHash,
      ...(params.extraHeaders ?? {}),
    };

    const sortedKeys = Object.keys(headers)
      .map((k) => k.toLowerCase())
      .sort();
    const canonicalHeaders = sortedKeys
      .map((k) => {
        const origKey = Object.keys(headers).find((h) => h.toLowerCase() === k)!;
        return `${k}:${headers[origKey].trim()}\n`;
      })
      .join('');
    const signedHeaders = sortedKeys.join(';');

    const canonicalRequest = [
      params.method,
      canonicalUri,
      '',
      canonicalHeaders,
      signedHeaders,
      params.payloadHash,
    ].join('\n');

    const scope = `${dateStamp}/${this.cfg.region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      scope,
      sha256Hex(canonicalRequest),
    ].join('\n');

    const kDate = hmacSha256(`AWS4${this.cfg.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, this.cfg.region);
    const kService = hmacSha256(kRegion, 's3');
    const kSigning = hmacSha256(kService, 'aws4_request');
    const signature = createHmac('sha256', kSigning)
      .update(stringToSign)
      .digest('hex');

    headers.Authorization = `AWS4-HMAC-SHA256 Credential=${this.cfg.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    return { url: url.toString(), headers };
  }

  async putObject(input: ArtifactPutInput): Promise<void> {
    const payloadHash = sha256Hex(input.body);
    const { url, headers } = this.signHeaders({
      method: 'PUT',
      objectKey: input.objectKey,
      payloadHash,
      extraHeaders: {
        'content-type': input.mimeType,
        'content-length': String(input.body.byteLength),
      },
    });
    const res = await fetch(url, {
      method: 'PUT',
      headers,
      body: new Uint8Array(input.body),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`对象存储上传失败 (${res.status}): ${text.slice(0, 200)}`);
    }
  }

  async getObjectStream(objectKey: string): Promise<Readable> {
    const { url, headers } = this.signHeaders({
      method: 'GET',
      objectKey,
      payloadHash: 'UNSIGNED-PAYLOAD',
    });
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok || !res.body) {
      throw new Error(`对象存储读取失败 (${res.status})`);
    }
    const { Readable: NodeReadable } = await import('node:stream');
    return NodeReadable.fromWeb(
      res.body as Parameters<typeof NodeReadable.fromWeb>[0],
    );
  }

  async deleteObject(objectKey: string): Promise<void> {
    const { url, headers } = this.signHeaders({
      method: 'DELETE',
      objectKey,
      payloadHash: 'UNSIGNED-PAYLOAD',
    });
    const res = await fetch(url, {
      method: 'DELETE',
      headers,
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok && res.status !== 404) {
      throw new Error(`对象存储删除失败 (${res.status})`);
    }
  }

  async getSignedDownloadUrl(
    input: ArtifactDownloadUrlInput,
  ): Promise<string> {
    const { url, host, canonicalUri } = this.buildObjectTarget(
      input.objectKey,
      this.cfg.publicBaseUrl,
    );
    assertValidHttpsUrl(`${url.protocol}//${url.host}`);

    const expires = Math.max(10, Math.min(input.expiresInSeconds ?? 300, 3600));
    const { amzDate, dateStamp } = formatAmzDate(new Date());
    const scope = `${dateStamp}/${this.cfg.region}/s3/aws4_request`;
    const queryEntries: Array<[string, string]> = [
      ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
      ['X-Amz-Credential', `${this.cfg.accessKeyId}/${scope}`],
      ['X-Amz-Date', amzDate],
      ['X-Amz-Expires', String(expires)],
      ['X-Amz-SignedHeaders', 'host'],
      [
        'response-content-disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(input.fileName)}`,
      ],
    ];
    queryEntries.sort(([a], [b]) => a.localeCompare(b));
    const canonicalQuery = queryEntries
      .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
      .join('&');

    const canonicalRequest = [
      'GET',
      canonicalUri,
      canonicalQuery,
      `host:${host}\n`,
      'host',
      'UNSIGNED-PAYLOAD',
    ].join('\n');

    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      scope,
      sha256Hex(canonicalRequest),
    ].join('\n');

    const kDate = hmacSha256(`AWS4${this.cfg.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, this.cfg.region);
    const kService = hmacSha256(kRegion, 's3');
    const kSigning = hmacSha256(kService, 'aws4_request');
    const signature = createHmac('sha256', kSigning)
      .update(stringToSign)
      .digest('hex');

    return `${url.protocol}//${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
  }
}

@Injectable()
export class ArtifactStorageFactory {
  create(config: ConfigService): ArtifactStoragePort {
    const rawDriver = (config.get<string>('ARTIFACT_STORAGE_DRIVER') ?? 'local')
      .trim()
      .toLowerCase();

    if (rawDriver === 's3' || rawDriver === 'oss') {
      const endpoint = (config.get<string>('ARTIFACT_S3_ENDPOINT') ?? '').trim();
      const bucket = (config.get<string>('ARTIFACT_S3_BUCKET') ?? '').trim();
      const region = (
        config.get<string>('ARTIFACT_S3_REGION') ?? 'cn-shanghai'
      ).trim();
      const accessKeyId = (
        config.get<string>('ARTIFACT_S3_ACCESS_KEY_ID') ?? ''
      ).trim();
      const secretAccessKey = (
        config.get<string>('ARTIFACT_S3_SECRET_ACCESS_KEY') ?? ''
      ).trim();
      const forcePathStyle =
        (config.get<string>('ARTIFACT_S3_FORCE_PATH_STYLE') ?? 'false')
          .trim()
          .toLowerCase() === 'true';
      const publicBaseUrl = (
        config.get<string>('ARTIFACT_S3_PUBLIC_BASE_URL') ?? ''
      ).trim();

      if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
        throw new Error(
          'ARTIFACT_STORAGE_DRIVER=s3/oss 时必须配置 ARTIFACT_S3_ENDPOINT、ARTIFACT_S3_BUCKET、ARTIFACT_S3_ACCESS_KEY_ID 和 ARTIFACT_S3_SECRET_ACCESS_KEY',
        );
      }

      return new S3ArtifactStorage({
        endpoint,
        bucket,
        region,
        accessKeyId,
        secretAccessKey,
        forcePathStyle,
        ...(publicBaseUrl ? { publicBaseUrl } : {}),
      });
    }

    const localDir =
      (config.get<string>('ARTIFACT_LOCAL_DIR') ?? '').trim() ||
      path.resolve(process.cwd(), 'data/artifacts');
    const signingSecret =
      (config.get<string>('ARTIFACT_SIGNING_SECRET') ?? '').trim() ||
      (config.get<string>('WORKBENCH_CLIENT_SECRET') ?? '').trim() ||
      (config.get<string>('WORKBENCH_GATEWAY_SIGNING_SECRET') ?? '').trim() ||
      'dev-local-artifact-signing-secret';
    const publicBaseUrl =
      (config.get<string>('ARTIFACT_PUBLIC_BASE_URL') ?? '').trim() ||
      (config.get<string>('WORKBENCH_PUBLIC_ORIGIN') ?? '').trim() ||
      undefined;

    return new LocalArtifactStorage(localDir, signingSecret, publicBaseUrl);
  }
}
