import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RepositoryError, ServiceError } from '@src/models/errors/layer.errors';
import { logError, redact } from '@src/utils/logger';

describe('redact', () => {
  const jwt = ['eyJhbGciOiJSUzI1NiJ9', 'eyJzdWIiOiJhYmMifQ', 'c2lnbmF0dXJlLXZhbHVl'].join('.');

  it.each([
    ['an email', 'User jane.doe+test@example.com exists', 'User [email] exists'],
    ['a phone number', 'bad value 0123456789', 'bad value [number]'],
    ['a phone number with its country code', 'to +60123456789.', 'to [number].'],
    ['a phone number with spaces and dashes', 'call 012-345 6789 now', 'call [number] now'],
    ['a sign-in code', 'code 12345678 is wrong', 'code [number] is wrong'],
    ['an access token', `token ${jwt} expired`, 'token [token] expired'],
    ['an authorization header', 'got Bearer abc.def', 'got Bearer [token]'],
  ])('hides %s', (_what, text, expected) => {
    expect(redact(text)).toBe(expected);
  });

  it.each([
    '3fa85f64-5717-4562-b3fc-2c963f66afa6',
    'JJ_IwjMKqosEPYA=',
    'arn:aws:dynamodb:ap-southeast-5:table/stg_vistaq_Prospects/index/byAgentAndStatus',
    '2026-12-30T00:11:25.413Z',
    'RM 5000 in 2026',
  ])('keeps %s, which is needed to find the cause', (text) => {
    expect(redact(text)).toBe(text);
  });
});

describe('logError', () => {
  const lines: string[] = [];

  beforeEach(() => {
    lines.length = 0;
    vi.spyOn(process.stdout, 'write').mockImplementation((line) => lines.push(String(line)) > 0);
  });
  afterEach(() => vi.restoreAllMocks());

  it('writes one JSON line with every cause and where the first one happened', () => {
    const root = new Error('Throttled for jane@example.com');
    logError('request_failed', new ServiceError('Users failed', new RepositoryError('findById failed', root)), {
      path: '/api/users',
    });

    expect(lines).toHaveLength(1);
    expect(lines[0].endsWith('\n')).toBe(true);
    expect(JSON.parse(lines[0])).toMatchObject({
      level: 'error',
      event: 'request_failed',
      path: '/api/users',
      error: ['ServiceError: Users failed', 'RepositoryError: findById failed', 'Error: Throttled for [email]'],
      stack: expect.arrayContaining([expect.stringContaining('logger.test.ts')]),
    });
  });

  it('leaves out the text a JSON error quotes, which can be a request body', () => {
    let error: unknown;
    try {
      JSON.parse('{"name": "Jane Doe" oops');
    } catch (caught) {
      error = caught;
    }

    logError('request_failed', error);

    expect(JSON.parse(lines[0]).error).toEqual(['SyntaxError: ']);
    expect(lines[0]).not.toContain('Jane');
  });
});
