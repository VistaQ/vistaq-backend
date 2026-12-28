import { describe, it, expect, beforeEach } from 'vitest';

import { DynamoDBDocumentClient, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';

import reportJobRepository from '@src/repositories/reportJob.repository';

const ddb = mockClient(DynamoDBDocumentClient);
const TABLE = `${process.env.TABLE_PREFIX}ReportJobs`;
const REF = 'SALES-REPORT-20260502143022873';

const conditionFailure = Object.assign(new Error('x'), {
  name: 'ConditionalCheckFailedException',
});

beforeEach(() => ddb.reset());

describe('ReportJobRepository.markProcessing', () => {
  it('moves the job only while it is still in the expected status', async () => {
    ddb.on(UpdateCommand).resolves({});

    await expect(reportJobRepository.markProcessing(REF, 'pending', 1)).resolves.toBe(true);

    const input = ddb.commandCalls(UpdateCommand)[0].args[0].input;
    expect(input.TableName).toBe(TABLE);
    expect(input.Key).toEqual({ reference: REF });
    expect(input.ConditionExpression).toBe('#status = :expected');
    expect(input.ExpressionAttributeValues).toMatchObject({
      ':expected': 'pending',
      ':status': 'processing',
      ':attempts': 1,
    });
    expect(input.UpdateExpression).toContain('REMOVE #error_message');
  });

  it('returns false when the job has left the expected status', async () => {
    ddb.on(UpdateCommand).rejects(conditionFailure);

    await expect(reportJobRepository.markProcessing(REF, 'failed', 2)).resolves.toBe(false);
  });
});

describe('ReportJobRepository.markFailedFrom', () => {
  it('records the reason only while the job is still in the expected status', async () => {
    ddb.on(UpdateCommand).resolves({});

    await expect(
      reportJobRepository.markFailedFrom(REF, 'processing', 'ETL service returned 503: down'),
    ).resolves.toBe(true);

    const input = ddb.commandCalls(UpdateCommand)[0].args[0].input;
    expect(input.ConditionExpression).toBe('#status = :expected');
    expect(input.ExpressionAttributeValues).toMatchObject({
      ':expected': 'processing',
      ':status': 'failed',
      ':error_message': 'ETL service returned 503: down',
    });
  });

  it('returns false when the job has already moved on', async () => {
    ddb.on(UpdateCommand).rejects(conditionFailure);

    await expect(reportJobRepository.markFailedFrom(REF, 'pending', 'x')).resolves.toBe(false);
  });
});

describe('ReportJobRepository.findJobFilesOlderThan', () => {
  it('queries byStatus for the given status before the cutoff and skips cleared files', async () => {
    ddb.on(QueryCommand).resolves({
      Items: [
        { reference: 'A', storage_path: '2026-05/a.xlsx' },
        { reference: 'B', storage_path: '' },
      ],
    });

    const files = await reportJobRepository.findJobFilesOlderThan('pending', '2026-12-27T00:00:00.000Z');

    expect(files).toEqual([{ reference: 'A', storage_path: '2026-05/a.xlsx' }]);
    const input = ddb.commandCalls(QueryCommand)[0].args[0].input;
    expect(input.IndexName).toBe('byStatus');
    expect(input.ExpressionAttributeValues).toEqual({
      ':status': 'pending',
      ':cutoff': '2026-12-27T00:00:00.000Z',
    });
  });
});
