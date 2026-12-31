import { SendMessageBatchCommand, SQSClient } from '@aws-sdk/client-sqs';
import {
  BatchGetCommand,
  BatchWriteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { marshall } from '@aws-sdk/util-dynamodb';
import type { Context, DynamoDBRecord, SQSEvent } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { handler as awardPoints } from '@src/handlers/awardPoints';
import { handler as statsRecompute } from '@src/handlers/statsRecompute';
import { handler as statsStream } from '@src/handlers/statsStream';
import { handler as api } from '@src/lambda';
import EnvVars from '@src/utils/env';

const ddb = mockClient(DynamoDBDocumentClient);
const sqs = mockClient(SQSClient);
const PREFIX = process.env.TABLE_PREFIX;
const REQUEST_ID = 'JJ_IwjMKqosEPYA=';
const lambda = { awsRequestId: 'invocation-1' } as Context;

const PERSONAL = ['Jane Doe', 'jane@example.com', '0123456789'];
const [name, email, phone] = PERSONAL;

let output: string[];
const logs = () =>
  output.filter((line) => line.startsWith('{"level"')).map((line) => JSON.parse(line));

type IAnswer = { statusCode: number; headers: Record<string, string>; body: string };
const call = (method: string, path: string, body?: object | string) =>
  (api as unknown as (event: object, context: Context) => Promise<IAnswer>)(
    {
      version: '2.0',
      rawPath: path,
      rawQueryString: 'search=jane@example.com',
      headers: { 'content-type': 'application/json' },
      requestContext: {
        requestId: REQUEST_ID,
        http: { method, path, sourceIp: '127.0.0.1' },
        authorizer: { jwt: { claims: { sub: 'a1', iat: 1_900_000_000 } } },
      },
      body: typeof body === 'object' ? JSON.stringify(body) : body,
      isBase64Encoded: false,
    },
    lambda,
  );

const record = (
  table: string,
  eventName: DynamoDBRecord['eventName'],
  { before, after }: { before?: object; after?: object },
): DynamoDBRecord => ({
  eventID: 'event-1',
  eventName,
  eventSourceARN: `arn:aws:dynamodb:eu-west-1:1:table/${PREFIX}${table}/stream/2026`,
  dynamodb: {
    SequenceNumber: '1',
    ...(before && { OldImage: marshall(before) as never }),
    ...(after && { NewImage: marshall(after) as never }),
  },
});

beforeEach(() => {
  output = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((line) => output.push(String(line)) > 0);
  EnvVars.StatsQueueUrl = 'https://sqs.test/stats.fifo';
  ddb.reset();
  sqs.reset();
  ddb.on(GetCommand).resolves({});
  ddb.on(GetCommand, { TableName: `${PREFIX}Users` }).resolves({
    Item: { id: 'a1', name: 'Agent', email: 'agent@example.com', role: 'agent', status: 'active' },
  });
  sqs.on(SendMessageBatchCommand).resolves({});
});
afterEach(() => vi.restoreAllMocks());

const addProspect = async () => {
  ddb.on(PutCommand).resolves({});
  const answer = await call('POST', '/api/prospects', { fullName: name, phoneNum: phone, email });
  return { answer, saved: ddb.commandCalls(PutCommand)[0].args[0].input.Item! };
};

describe('one correlation id from the request to its points and figures', () => {
  it('sends the id back and saves it with the prospect, but not in the answer', async () => {
    const { answer, saved } = await addProspect();

    expect(answer.statusCode).toBe(201);
    expect(answer.headers['x-correlation-id']).toBe(REQUEST_ID);
    expect(saved.correlation_id).toBe(REQUEST_ID);
    expect(answer.body).not.toContain(REQUEST_ID);
    expect(logs()).toEqual([]);
  });

  it('names the request when its points cannot be awarded', async () => {
    const { saved } = await addProspect();
    ddb.on(GetCommand).rejects(new Error(`Table is throttled for ${email}`));

    const result = await awardPoints({ Records: [record('Prospects', 'INSERT', { after: saved })] }, lambda);

    expect(result.batchItemFailures).toHaveLength(1);
    expect(logs()).toEqual([
      expect.objectContaining({
        event: 'stream_record_failed',
        correlationId: REQUEST_ID,
        requestId: 'invocation-1',
        consumer: 'awardPoints',
        table: 'Prospects',
        change: 'INSERT',
        recordId: saved.id,
        eventId: 'event-1',
      }),
    ]);
    for (const value of PERSONAL) expect(output.join()).not.toContain(value);
  });

  it('carries the id through the queue to the figures', async () => {
    const { saved } = await addProspect();
    await statsStream({ Records: [record('Prospects', 'INSERT', { after: saved })] });
    const body = sqs.commandCalls(SendMessageBatchCommand)[0].args[0].input.Entries![0].MessageBody!;
    ddb.on(QueryCommand).rejects(new Error('Table is throttled'));

    await statsRecompute({ Records: [{ messageId: 'm1', body }] } as SQSEvent, lambda);

    expect(logs()).toEqual([
      expect.objectContaining({ event: 'figures_queued', correlationId: REQUEST_ID }),
      expect.objectContaining({
        event: 'recompute_failed',
        correlationIds: [REQUEST_ID],
        requestId: 'invocation-1',
        agentId: 'a1',
        recordIds: [saved.id],
      }),
    ]);
  });

  it('names the requests when a batch cannot be queued', async () => {
    const { saved } = await addProspect();
    sqs.on(SendMessageBatchCommand).rejects(new Error('Queue is gone'));

    await statsStream({ Records: [record('Prospects', 'INSERT', { after: saved })] }, lambda);

    expect(logs()).toEqual([
      expect.objectContaining({ event: 'stream_batch_failed', correlationIds: [REQUEST_ID], recordIds: [saved.id] }),
    ]);
  });

  it('replaces the id when the prospect is changed', async () => {
    ddb.on(GetCommand, { TableName: `${PREFIX}Prospects` }).resolves({
      Item: { id: 'p1', agent_id: 'a1', stage_history: [], correlation_id: 'an-earlier-request' },
    });
    ddb.on(UpdateCommand).resolves({ Attributes: { id: 'p1', agent_id: 'a1' } });

    await call('PUT', '/api/prospects/p1', { fullName: name });

    expect(ddb.commandCalls(UpdateCommand)[0].args[0].input.ExpressionAttributeValues).toMatchObject({
      ':correlation_id': REQUEST_ID,
    });
  });

  it('saves the id when an agent joins a coaching session', async () => {
    const id = '3fa85f64-5717-4562-b3fc-2c963f66afa6';
    ddb.on(GetCommand, { TableName: `${PREFIX}CoachingSessions` }).resolves({
      Item: { id, created_by: 't1', group_ids: [], agent_ids: [], start_date: '2026-12-30T01:00:00.000Z' },
    });
    ddb.on(TransactWriteCommand).resolves({});

    const answer = await call('POST', `/api/coaching-sessions/${id}/join`);

    expect(answer.statusCode).toBe(200);
    const [join] = ddb.commandCalls(TransactWriteCommand)[0].args[0].input.TransactItems!;
    expect(join.Put!.Item).toMatchObject({ status: 'joined', correlation_id: REQUEST_ID });
  });

  it('saves the id when a session is created for agents, and when they are marked as not attending', async () => {
    const id = '3fa85f64-5717-4562-b3fc-2c963f66afa6';
    ddb.on(GetCommand, { TableName: `${PREFIX}Users` }).resolves({
      Item: { id: 'a1', name: 'Trainer', email: 't@example.com', role: 'master_trainer', status: 'active' },
    });
    ddb.on(BatchGetCommand).resolves({ Responses: { [`${PREFIX}Users`]: [{ id, name, email, role: 'agent', status: 'active' }] } });
    ddb.on(PutCommand).resolves({});
    ddb.on(UpdateCommand).resolves({});
    ddb.on(BatchWriteCommand).resolves({});
    ddb.on(TransactWriteCommand).resolves({});
    ddb.on(QueryCommand).resolves({ Items: [] });

    const created = await call('POST', '/api/coaching-sessions', {
      coachingType: 'group_coaching',
      title: 'Talk',
      startDate: '2099-12-01T01:00:00Z',
      endDate: '2099-12-01T02:00:00Z',
      trainingMode: 'online',
      agentIds: [id],
    });

    expect(created).toMatchObject({ statusCode: 201 });
    const pending = ddb.commandCalls(PutCommand).map((c) => c.args[0].input).find((i) => i.TableName === `${PREFIX}CoachingAttendance`);
    expect(pending?.Item).toMatchObject({ status: 'pending', correlation_id: REQUEST_ID });

    ddb.on(GetCommand, { TableName: `${PREFIX}CoachingSessions` }).resolves({
      Item: { id, created_by: 'a1', group_ids: [], agent_ids: [], start_date: '2026-12-01T01:00:00.000Z', end_date: '2026-12-01T02:00:00.000Z' },
    });
    ddb.on(QueryCommand, { TableName: `${PREFIX}CoachingAttendance` }).resolves({ Items: [{ session_id: id, agent_key: 'a2', status: 'pending' }] });

    const marked = await call('POST', `/api/coaching-sessions/${id}/mark-non-attendees`);

    expect(marked).toMatchObject({ statusCode: 200 });
    const mark = ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input).find((i) => i.TableName === `${PREFIX}CoachingAttendance`);
    expect(Object.values(mark?.ExpressionAttributeValues ?? {})).toEqual(expect.arrayContaining(['did_not_attend', REQUEST_ID]));
  });

  it('does not blame the last save for a failed delete', async () => {
    ddb.on(GetCommand).rejects(new Error('Table is throttled'));
    const before = { id: 'p1', agent_id: 'a1', correlation_id: 'an-earlier-request' };

    await awardPoints({ Records: [record('Prospects', 'REMOVE', { before })] });

    expect(logs()[0]).toMatchObject({ change: 'REMOVE', recordId: 'p1' });
    expect(output.join()).not.toContain('an-earlier-request');
  });
});

describe('the line each stream event leaves', () => {
  const before = {
    id: 'p1',
    agent_id: 'a1',
    prospect_name: 'John Roe',
    prospect_phone: '0198765432',
    appointment_status: 'scheduled',
    products_sold: [{ name: 'Plan', amount: 1 }],
    updated_at: '2026-12-29T01:00:00.000Z',
    correlation_id: 'an-earlier-request',
  };
  const after = {
    ...before,
    prospect_phone: phone,
    appointment_status: 'done',
    appointment_location: 'Jalan Rahsia 5',
    updated_at: '2026-12-30T01:00:00.000Z',
    correlation_id: REQUEST_ID,
  };
  const about = { correlationId: REQUEST_ID, table: 'Prospects', change: 'MODIFY', recordId: 'p1' };
  const changedFields = ['appointment_location', 'appointment_status', 'prospect_phone'];
  const changed = { Records: [record('Prospects', 'MODIFY', { before, after })] };

  beforeEach(() => {
    ddb.on(GetCommand, { TableName: `${PREFIX}PointActivityTypes` }).resolves({ Item: { name: 'any', subject_type: 'prospect' } });
    ddb.on(GetCommand, { TableName: `${PREFIX}PointConfigs` }).resolves({ Item: { points: 30, category: 'sales' } });
    ddb.on(TransactWriteCommand).resolves({});
    ddb.on(QueryCommand).resolves({ Items: [] });
  });

  it('shows the points a change earned and which fields changed, but never their values', async () => {
    await awardPoints(changed);

    expect(logs()).toEqual([
      { level: 'info', event: 'points_awarded', ...about, changedFields, activity: 'sales_meeting', points: 30 },
    ]);
  });

  it('says so when a change earns nothing', async () => {
    await awardPoints({ Records: [record('Prospects', 'MODIFY', { before, after: { ...before, prospect_name: name, correlation_id: REQUEST_ID } })] });

    expect(logs()).toEqual([
      { level: 'info', event: 'no_points_awarded', ...about, changedFields: ['prospect_name'], points: 0, reason: 'no activity' },
    ]);
  });

  it('does not count points twice when the same event comes again', async () => {
    ddb.on(TransactWriteCommand).rejects(
      Object.assign(new Error('Transaction cancelled'), {
        name: 'TransactionCanceledException',
        CancellationReasons: [{ Code: 'ConditionalCheckFailed' }],
      }),
    );

    await awardPoints(changed);

    expect(logs()).toEqual([
      { level: 'info', event: 'no_points_awarded', ...about, changedFields, activity: 'sales_meeting', points: 0, reason: 'already awarded' },
    ]);
  });

  it('shows the points a deleted prospect takes back, without blaming the last save', async () => {
    ddb.on(QueryCommand).resolves({ Items: [{ subject_id: 'p1', subject_type: 'prospect', points: 40 }] });

    await awardPoints({ Records: [record('Prospects', 'REMOVE', { before })] });

    expect(logs()).toEqual([
      { level: 'info', event: 'points_awarded', table: 'Prospects', change: 'REMOVE', recordId: 'p1', activity: 'prospect_deleted', points: -40 },
    ]);
  });

  it('follows the same change to the figures', async () => {
    await statsStream(changed);
    const body = sqs.commandCalls(SendMessageBatchCommand)[0].args[0].input.Entries![0].MessageBody!;
    await statsRecompute({ Records: [{ messageId: 'm1', body }] } as SQSEvent);

    expect(logs()).toEqual([
      { level: 'info', event: 'figures_queued', ...about, changedFields },
      { level: 'info', event: 'figures_updated', correlationIds: [REQUEST_ID], agentId: 'a1', recordIds: ['p1'] },
    ]);
  });
});

describe('the error log of the API', () => {
  it('logs a server error once, with its cause but without the query or the body', async () => {
    ddb.on(PutCommand).rejects(new Error(`Write refused for ${email}, ${phone}`));

    const answer = await call('POST', '/api/prospects', { fullName: name, phoneNum: phone, email });

    expect(answer).toMatchObject({ statusCode: 500, body: '{"message":"Server Error"}' });
    expect(logs()).toEqual([
      expect.objectContaining({
        event: 'request_failed',
        correlationId: REQUEST_ID,
        requestId: 'invocation-1',
        method: 'POST',
        path: '/api/prospects',
        status: 500,
      }),
    ]);
    expect(logs()[0].error.at(-1)).toContain('Write refused for [email], [number]');
    for (const value of PERSONAL) expect(output.join()).not.toContain(value);
  });

  it('logs nothing for a mistake of the caller', async () => {
    expect((await call('GET', '/api/no/such/route')).statusCode).toBe(404);
    expect((await call('POST', '/api/prospects', { fullName: '' })).statusCode).toBe(400);

    expect(logs()).toEqual([]);
  });

  it('answers a failed user lookup with 503 and its id, and logs the cause once', async () => {
    ddb.on(GetCommand).rejects(new Error('Table is gone'));
    ddb.on(GetCommand, { TableName: `${PREFIX}Users` }).rejects(new Error('Table is gone'));

    const answer = await call('GET', '/api/auth/me');

    expect(answer).toMatchObject({ statusCode: 503, body: '{"message":"Something went wrong. Please try again."}' });
    expect(answer.headers['x-correlation-id']).toBe(REQUEST_ID);
    expect(logs()).toEqual([
      expect.objectContaining({ event: 'request_failed', correlationId: REQUEST_ID, requestId: 'invocation-1', path: '/api/auth/me', status: 503 }),
    ]);
    expect(logs()[0].error.at(-1)).toContain('Table is gone');
  });

  it('logs an activity that has no points set', async () => {
    await awardPoints({
      Records: [record('Prospects', 'INSERT', { after: { id: 'p1', agent_id: 'a1', correlation_id: REQUEST_ID } })],
    });

    expect(logs()).toEqual([
      expect.objectContaining({ event: 'points_not_configured', activity: 'prospect_created', recordId: 'p1', correlationId: REQUEST_ID }),
      expect.objectContaining({ event: 'no_points_awarded', activity: 'prospect_created', points: 0, reason: 'no points set' }),
    ]);
  });

  it('warns when a joined session earns no points', async () => {
    ddb.on(GetCommand, { TableName: `${PREFIX}CoachingSessions` }).resolves({
      Item: { id: 's1', coaching_type: 'seminar', start_date: '2026-12-30T01:00:00.000Z', end_date: '2026-12-30T02:00:00.000Z' },
    });

    await awardPoints({
      Records: [record('CoachingAttendance', 'INSERT', { after: { id: 'att1', agent_id: 'a1', session_id: 's1', status: 'joined', correlation_id: REQUEST_ID } })],
    });

    expect(logs()).toEqual([
      expect.objectContaining({ level: 'warn', event: 'coaching_points_skipped', reason: 'unknown coaching type', coachingType: 'seminar', correlationId: REQUEST_ID }),
      expect.objectContaining({ level: 'info', event: 'no_points_awarded', table: 'CoachingAttendance', recordId: 'att1', reason: 'unknown coaching type' }),
    ]);
  });
});
