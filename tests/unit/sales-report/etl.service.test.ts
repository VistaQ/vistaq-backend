import { describe, it, expect, afterEach, vi } from 'vitest';

// Set env vars BEFORE importing — EnvVars captures them at module load time
vi.hoisted(() => {
  process.env.ETL_SERVICE_URL = 'http://etl';
  process.env.ETL_API_KEY = 'test-key';
});

import etlService from '@src/services/etl.service';
import { EtlServiceError } from '@src/models/errors/reportJob.errors';

const REF = 'SALES-REPORT-20260502143022873';
const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });

describe('EtlService.kickoff', () => {
  it('POSTs the job_reference payload with the bearer key', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true, status: 200, json: async () => ({ accepted: true }),
    });
    global.fetch = fetchMock as never;

    await etlService.kickoff({
      reference: REF, fileUrl: 'https://signed/', callbackUrl: 'https://api/cb',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://etl/process');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer test-key');
    const body = JSON.parse(init.body);
    expect(body).toEqual({
      job_reference: REF, file_url: 'https://signed/', callback_url: 'https://api/cb',
    });
  });

  it('throws EtlServiceError when ETL returns non-2xx', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false, status: 502, text: async () => 'bad gateway',
    }) as never;

    await expect(
      etlService.kickoff({ reference: REF, fileUrl: 'u', callbackUrl: 'c' }),
    ).rejects.toBeInstanceOf(EtlServiceError);
  });

  it('gives the request a timeout signal', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 202 });
    global.fetch = fetchMock as never;

    await etlService.kickoff({ reference: REF, fileUrl: 'u', callbackUrl: 'c' });

    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it('names the 10 second limit when the ETL does not answer in time', async () => {
    global.fetch = vi.fn().mockRejectedValue(
      new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
    ) as never;

    await expect(
      etlService.kickoff({ reference: REF, fileUrl: 'u', callbackUrl: 'c' }),
    ).rejects.toThrow('ETL service did not answer within 10 seconds');
  });

  it('throws EtlServiceError when fetch rejects (network failure)', async () => {
    global.fetch = vi.fn().mockRejectedValue(new Error('ECONNREFUSED')) as never;

    await expect(
      etlService.kickoff({ reference: REF, fileUrl: 'u', callbackUrl: 'c' }),
    ).rejects.toBeInstanceOf(EtlServiceError);
  });
});
