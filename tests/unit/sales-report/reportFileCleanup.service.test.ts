import { describe, it, expect, beforeEach, vi } from 'vitest';

import { DeleteObjectsCommand, S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';

vi.hoisted(() => {
  process.env.REPORTS_BUCKET = 'test-reports';
});

import reportFileCleanupService from '@src/services/reportFileCleanup.service';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
const HOUR = 60 * 60 * 1000;

interface ISeedJob {
  reference: string;
  status: string;
  storage_path: string;
  created_at: string;
}

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

function seed(jobs: ISeedJob[], submittedMeanwhile: string[] = [], unreachable: string[] = []) {
  ddb.on(QueryCommand, { IndexName: 'byStatus' }).callsFake((input) => ({
    Items: jobs.filter(
      (job) =>
        job.status === input.ExpressionAttributeValues[':status'] &&
        job.created_at < input.ExpressionAttributeValues[':cutoff'],
    ),
  }));
  ddb.on(UpdateCommand).callsFake((input) => {
    if (input.ConditionExpression && submittedMeanwhile.includes(input.Key.reference)) {
      throw Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' });
    }
    if (unreachable.includes(input.Key.reference)) throw new Error('ProvisionedThroughputExceeded');
    return {};
  });
  s3.on(DeleteObjectsCommand).resolves({});
}

const abandonUpdates = () =>
  ddb
    .commandCalls(UpdateCommand)
    .map((call) => call.args[0].input)
    .filter((input) => input.ExpressionAttributeValues?.[':expected'] === 'pending');

const deletedKeys = () =>
  s3.commandCalls(DeleteObjectsCommand).flatMap((call) => call.args[0].input.Delete!.Objects!.map((o) => o.Key));

beforeEach(() => {
  ddb.reset();
  s3.reset();
});

describe('ReportFileCleanupService.cleanupOldReportFiles', () => {
  it('marks an upload left pending for two days failed and deletes its file', async () => {
    seed([{ reference: 'OLD', status: 'pending', storage_path: '2026-05/old.xlsx', created_at: ago(48 * HOUR) }]);

    const result = await reportFileCleanupService.cleanupOldReportFiles();

    const [update] = abandonUpdates();
    expect(update.Key).toEqual({ reference: 'OLD' });
    expect(update.ExpressionAttributeValues).toMatchObject({
      ':status': 'failed',
      ':error_message': 'Upload was not submitted',
    });
    expect(deletedKeys()).toEqual(['2026-05/old.xlsx']);
    expect(result).toEqual({ deletedCount: 1, failedCount: 0, abandonedCount: 1 });
  });

  it('leaves an upload started an hour ago and its file alone', async () => {
    seed([{ reference: 'NEW', status: 'pending', storage_path: '2026-05/new.xlsx', created_at: ago(HOUR) }]);

    const result = await reportFileCleanupService.cleanupOldReportFiles();

    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
    expect(s3.commandCalls(DeleteObjectsCommand)).toHaveLength(0);
    expect(result).toEqual({ deletedCount: 0, failedCount: 0, abandonedCount: 0 });
  });

  it('keeps the file of a job submitted between the query and the update', async () => {
    seed(
      [{ reference: 'RACE', status: 'pending', storage_path: '2026-05/race.xlsx', created_at: ago(48 * HOUR) }],
      ['RACE'],
    );

    const result = await reportFileCleanupService.cleanupOldReportFiles();

    expect(s3.commandCalls(DeleteObjectsCommand)).toHaveLength(0);
    expect(result.abandonedCount).toBe(0);
  });

  it('counts a job it could not mark, leaves it pending and still deletes the other files', async () => {
    seed(
      [
        { reference: 'DONE', status: 'completed', storage_path: '2026-04/done.xlsx', created_at: ago(40 * 24 * HOUR) },
        { reference: 'STUCK', status: 'pending', storage_path: '2026-05/stuck.xlsx', created_at: ago(48 * HOUR) },
        { reference: 'OLD', status: 'pending', storage_path: '2026-05/old.xlsx', created_at: ago(48 * HOUR) },
      ],
      [],
      ['STUCK'],
    );

    const result = await reportFileCleanupService.cleanupOldReportFiles();

    expect(deletedKeys()).toEqual(['2026-04/done.xlsx', '2026-05/old.xlsx']);
    expect(result).toEqual({ deletedCount: 2, failedCount: 1, abandonedCount: 1 });
  });

  it('still deletes completed files past the retention window alongside abandoned uploads', async () => {
    seed([
      { reference: 'DONE', status: 'completed', storage_path: '2026-04/done.xlsx', created_at: ago(40 * 24 * HOUR) },
      { reference: 'RECENT', status: 'completed', storage_path: '2026-05/recent.xlsx', created_at: ago(5 * 24 * HOUR) },
      { reference: 'OLD', status: 'pending', storage_path: '2026-05/old.xlsx', created_at: ago(48 * HOUR) },
    ]);

    const result = await reportFileCleanupService.cleanupOldReportFiles();

    expect(deletedKeys()).toEqual(['2026-04/done.xlsx', '2026-05/old.xlsx']);
    expect(result).toEqual({ deletedCount: 2, failedCount: 0, abandonedCount: 1 });
  });
});
