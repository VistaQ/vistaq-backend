import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';

import app from '@src/app';

const ddb = mockClient(DynamoDBDocumentClient);
const PREFIX = process.env.TABLE_PREFIX;
const EVENT_ID = '3fa85f64-5717-4562-b3fc-2c963f66afa6';

const storeEvent = (fields: object) =>
  ddb.on(GetCommand, { TableName: `${PREFIX}Events` }).resolves({
    Item: {
      id: EVENT_ID,
      event_title: 'Quarterly kickoff',
      description: 'Targets and new products',
      start_date: '2026-12-30T01:00:00.000Z',
      end_date: '2026-12-30T03:00:00.000Z',
      status: 'upcoming',
      type: 'online',
      meeting_link: 'https://meet.example.com/kickoff',
      visibility: 'public',
      created_by: 'trainer-1',
      created_by_role: 'trainer',
      group_ids: ['group-1'],
      agent_ids: ['agent-1'],
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z',
      ...fields,
    },
  });
const openSignedOut = () => request(app).get(`/api/events/${EVENT_ID}/public`);

beforeEach(() => {
  ddb.reset();
  ddb.on(GetCommand).resolves({});
  ddb.on(GetCommand, { TableName: `${PREFIX}Users` }).resolves({
    Item: { id: 'trainer-1', name: 'Tina Trainer', email: 'trainer@example.com', role: 'trainer', status: 'active' },
  });
});

describe('a public event link opened without signing in', () => {
  it('shows a public event, without who was invited', async () => {
    storeEvent({});

    const res = await openSignedOut();

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ event_title: 'Quarterly kickoff', created_by_name: 'Tina Trainer' });
    expect(JSON.stringify(res.body)).not.toMatch(/group-1|agent-1|trainer@example\.com/);
  });

  it.each([
    ['private', { visibility: 'private' }],
    ['cancelled', { status: 'cancelled' }],
  ])('answers 404 for a %s event', async (_case, fields) => {
    storeEvent(fields);

    const res = await openSignedOut();

    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain('Quarterly kickoff');
  });

  it('answers 404 for an event that does not exist', async () => {
    expect((await openSignedOut()).status).toBe(404);
  });
});
