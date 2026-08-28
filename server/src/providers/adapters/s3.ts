import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
  type ServerSideEncryption,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { ProviderContext, StorageProvider } from '../contracts';

/**
 * S3-compatible storage.
 *
 * One adapter covers MinIO (local), AWS S3 (production, ap-south-1 for India
 * residency) and Cloudflare R2 — they differ only in endpoint and whether
 * path-style addressing is required.
 *
 * Multipart matters here: the browser uploads MediaRecorder chunks straight to
 * storage using presigned part URLs, so a 60-minute recording never passes
 * through our server. That keeps the API stateless and the memory flat.
 */

interface S3Config {
  endpoint?: string;
  region?: string;
  bucket?: string;
  forcePathStyle?: boolean;
  sse?: 'SSE-S3' | 'SSE-KMS' | 'none';
  kmsKeyId?: string;
}

export class S3StorageProvider implements StorageProvider {
  readonly kind = 'STORAGE' as const;
  readonly adapterKey = 's3';
  readonly requiresCredentials = true;

  capabilities = {
    streaming: false,
    languages: [],
    regions: [process.env.S3_REGION ?? 'ap-south-1'],
  };

  private client!: S3Client;
  private bucket!: string;
  private sse: S3Config['sse'] = 'none';
  private kmsKeyId?: string;

  async init(config: Record<string, unknown>, secrets: Record<string, unknown>): Promise<void> {
    const c = config as S3Config;

    const region = c.region ?? process.env.S3_REGION ?? 'ap-south-1';
    const endpoint = c.endpoint ?? process.env.S3_ENDPOINT;
    this.bucket = c.bucket ?? process.env.S3_BUCKET ?? 'assessment-recordings';
    this.sse = c.sse ?? (process.env.S3_SSE as S3Config['sse']) ?? 'none';
    this.kmsKeyId = c.kmsKeyId;
    this.capabilities = { ...this.capabilities, regions: [region] };

    const accessKeyId =
      (secrets.accessKeyId as string | undefined) ?? process.env.S3_ACCESS_KEY_ID;
    const secretAccessKey =
      (secrets.secretAccessKey as string | undefined) ?? process.env.S3_SECRET_ACCESS_KEY;

    this.client = new S3Client({
      region,
      ...(endpoint ? { endpoint } : {}),
      // MinIO and R2 need path-style; real S3 uses virtual-hosted style.
      forcePathStyle:
        c.forcePathStyle ?? process.env.S3_FORCE_PATH_STYLE === 'true',
      // Omitting credentials lets the SDK use the instance role in production,
      // which is preferable to long-lived keys in the environment.
      ...(accessKeyId && secretAccessKey
        ? { credentials: { accessKeyId, secretAccessKey } }
        : {}),
    });
  }

  private encryption(): { ServerSideEncryption?: ServerSideEncryption; SSEKMSKeyId?: string } {
    if (this.sse === 'SSE-S3') return { ServerSideEncryption: 'AES256' };
    if (this.sse === 'SSE-KMS') {
      return {
        ServerSideEncryption: 'aws:kms',
        ...(this.kmsKeyId ? { SSEKMSKeyId: this.kmsKeyId } : {}),
      };
    }
    return {};
  }

  async healthCheck(): Promise<{ ok: boolean; latencyMs?: number; error?: string }> {
    const started = Date.now();
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
      return { ok: true, latencyMs: Date.now() - started };
    } catch (e) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  async getUploadUrl(key: string, o: { contentType?: string; expiresSec?: number } = {}) {
    return getSignedUrl(
      this.client,
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ...(o.contentType ? { ContentType: o.contentType } : {}),
        ...this.encryption(),
      }),
      { expiresIn: o.expiresSec ?? 900 },
    );
  }

  async getDownloadUrl(key: string, o: { expiresSec?: number } = {}) {
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
      expiresIn: o.expiresSec ?? 900,
    });
  }

  async createMultipartUpload(key: string, o: { contentType?: string } = {}) {
    const res = await this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        ...(o.contentType ? { ContentType: o.contentType } : {}),
        ...this.encryption(),
      }),
    );
    if (!res.UploadId) throw new Error(`S3 did not return an UploadId for ${key}`);
    return { uploadId: res.UploadId };
  }

  async getPartUploadUrl(key: string, uploadId: string, partNumber: number) {
    return getSignedUrl(
      this.client,
      new UploadPartCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      }),
      { expiresIn: 3600 },
    );
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: { partNumber: number; etag: string }[],
  ) {
    const res = await this.client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: {
          // S3 rejects out-of-order parts, and the browser may well report them
          // out of order after a retry.
          Parts: [...parts]
            .sort((a, b) => a.partNumber - b.partNumber)
            .map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })),
        },
      }),
    );
    return { key, etag: res.ETag ?? '' };
  }

  /**
   * Abandon an incomplete upload.
   *
   * Worth calling on failure: S3 bills for orphaned multipart parts until they
   * are aborted or a lifecycle rule sweeps them, and a candidate whose browser
   * crashes mid-assessment leaves exactly that behind.
   */
  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    await this.client.send(
      new AbortMultipartUploadCommand({ Bucket: this.bucket, Key: key, UploadId: uploadId }),
    );
  }

  async put(
    key: string,
    body: Buffer,
    o: { contentType?: string; encryption?: 'SSE-S3' | 'SSE-KMS' | 'none' } = {},
  ) {
    const previous = this.sse;
    if (o.encryption) this.sse = o.encryption;
    try {
      const res = await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: body,
          ...(o.contentType ? { ContentType: o.contentType } : {}),
          ...this.encryption(),
        }),
      );
      return { key, etag: res.ETag ?? '' };
    } finally {
      this.sse = previous;
    }
  }

  async get(key: string): Promise<Buffer> {
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    if (!res.Body) throw new Error(`Empty body for ${key}`);
    return Buffer.from(await res.Body.transformToByteArray());
  }

  async head(key: string) {
    try {
      const res = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return {
        sizeBytes: res.ContentLength ?? 0,
        ...(res.ContentType ? { contentType: res.ContentType } : {}),
      };
    } catch {
      // Absent is a normal answer, not an error.
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async dispose(): Promise<void> {
    this.client?.destroy();
  }

  /** Storage bytes are metered on write so they show in the cost dashboard. */
  meterPut(ctx: ProviderContext, bytes: number): void {
    ctx.meter.record({ unit: 'STORAGE_BYTES', quantity: bytes, metadata: { adapter: 's3' } });
  }
}
