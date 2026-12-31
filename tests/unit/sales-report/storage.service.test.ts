import { describe, it, expect, beforeEach, vi } from 'vitest';

import { HeadObjectCommand, NotFound, S3Client, S3ServiceException } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';

vi.hoisted(() => {
  process.env.REPORTS_BUCKET = 'test-reports';
});

import storageService from '@src/services/storage.service';
import { StorageServiceError } from '@src/models/errors/storage.error';

const s3 = mockClient(S3Client);
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const KEY = '2026-05/0b7c2d4e-1f3a-4b5c-8d9e-0a1b2c3d4e5f.xlsx';

beforeEach(() => s3.reset());

const decodePolicy = (fields: Record<string, string>) =>
  JSON.parse(Buffer.from(fields.Policy, 'base64').toString('utf8')) as {
    expiration: string;
    conditions: unknown[];
  };

describe('StorageService.presignedUpload', () => {
  it('pins the key, the xlsx content type, the size range and the expiry in the policy', async () => {
    const before = Date.now();

    const { url, fields } = await storageService.presignedUpload({
      key: KEY,
      contentType: XLSX,
      maxBytes: 10 * 1024 * 1024,
      expiresInSeconds: 900,
    });

    expect(url).toContain('test-reports');
    expect(fields.key).toBe(KEY);
    expect(fields['Content-Type']).toBe(XLSX);

    const policy = decodePolicy(fields);
    expect(policy.conditions).toContainEqual({ bucket: 'test-reports' });
    expect(policy.conditions).toContainEqual({ key: KEY });
    expect(policy.conditions).toContainEqual({ 'Content-Type': XLSX });
    expect(policy.conditions).toContainEqual(['content-length-range', 1, 10 * 1024 * 1024]);
    expect(policy.conditions).not.toContainEqual(expect.arrayContaining(['starts-with']));

    const expiresIn = new Date(policy.expiration).getTime() - before;
    expect(expiresIn).toBeGreaterThan(899_000);
    expect(expiresIn).toBeLessThanOrEqual(901_000);
  });
});

describe('StorageService.headSize', () => {
  it('returns the stored size', async () => {
    s3.on(HeadObjectCommand, { Bucket: 'test-reports', Key: KEY }).resolves({ ContentLength: 8_000_000 });

    await expect(storageService.headSize(KEY)).resolves.toBe(8_000_000);
  });

  it('returns null when there is no object at the key', async () => {
    s3.on(HeadObjectCommand).rejects(new NotFound({ message: 'Not Found', $metadata: { httpStatusCode: 404 } }));

    await expect(storageService.headSize(KEY)).resolves.toBeNull();
  });

  it('returns null for a blank key without calling S3', async () => {
    await expect(storageService.headSize('')).resolves.toBeNull();
    expect(s3.commandCalls(HeadObjectCommand)).toHaveLength(0);
  });

  it('throws a StorageServiceError for a refused request rather than calling the file missing', async () => {
    s3.on(HeadObjectCommand).rejects(
      new S3ServiceException({ name: 'Forbidden', $fault: 'client', $metadata: { httpStatusCode: 403 } }),
    );

    await expect(storageService.headSize(KEY)).rejects.toBeInstanceOf(StorageServiceError);
  });
});
