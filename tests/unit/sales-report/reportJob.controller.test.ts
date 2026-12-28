import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Mock } from 'vitest';

import type { NextFunction, Response } from 'express';
import type {
  ICreateJobReq, IGetJobReq, IRetryJobReq, ICompleteJobReq, ISubmitJobReq,
} from '@src/controllers/reportJob.controller';
import reportJobController from '@src/controllers/reportJob.controller';
import reportJobService from '@src/services/reportJob.service';
import {
  EtlKickoffFailedError,
  JobNotPendingError,
  JobNotRetryableError,
  ReportFileMissingError,
  ReportJobForbiddenError,
  ReportJobNotFoundError,
} from '@src/models/errors/reportJob.errors';
import { NonConsecutiveUploadError } from '@src/models/errors/salesReport.errors';
import type { RouteError } from '@src/models/errors/route.error';
import HttpStatusCodes from '@src/utils/HttpStatusCodes';

vi.mock('@src/services/reportJob.service', () => ({
  __esModule: true,
  default: {
    createJob: vi.fn(), submitJob: vi.fn(), completeJob: vi.fn(),
    getJob: vi.fn(), retryJob: vi.fn(),
  },
}));

const mkRes = () => {
  const res = {} as Partial<Response>;
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  res.end = vi.fn().mockReturnValue(res);
  return res as Response;
};

beforeEach(() => vi.resetAllMocks());

const REF = 'SALES-REPORT-20260502143022873';
const throughGateway = {
  apiGateway: { event: { requestContext: { domainName: 'stg-api.vistaq.co' } } },
};

describe('ReportJobController.create', () => {
  const baseReq = (role: string): ICreateJobReq => ({
    ...throughGateway,
    user: { id: 'u1', role },
    body: { reportYear: 2026, reportMonth: 5, fileName: 'may.xlsx' },
  } as unknown as ICreateJobReq);
  const upload = {
    reference: REF,
    upload: { url: 'https://test-reports.s3.ap-southeast-5.amazonaws.com/', fields: { key: '2026-05/x.xlsx' } },
    expiresAt: '2026-12-28T10:15:00.000Z',
    maxBytes: 10 * 1024 * 1024,
  };

  it('returns 201 with the reference and the upload target', async () => {
    (reportJobService.createJob as Mock).mockResolvedValue(upload);
    const res = mkRes();
    const next = vi.fn() as NextFunction;

    await reportJobController.create(baseReq('group_leader'), res, next);

    expect(reportJobService.createJob).toHaveBeenCalledWith({
      uploadedBy: 'u1',
      fileName: 'may.xlsx',
      reportYear: 2026,
      reportMonth: 5,
    });
    expect(res.status).toHaveBeenCalledWith(HttpStatusCodes.CREATED);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: upload });
  });

  it('returns 403 for non-manager without creating a job', async () => {
    const res = mkRes();
    const next = vi.fn() as unknown as NextFunction;
    await reportJobController.create(baseReq('agent'), res, next);
    const err = (next as Mock).mock.calls[0][0] as RouteError;
    expect(err.status).toBe(HttpStatusCodes.FORBIDDEN);
    expect(reportJobService.createJob).not.toHaveBeenCalled();
  });

  it('maps NonConsecutiveUploadError to 409 Conflict', async () => {
    (reportJobService.createJob as Mock).mockRejectedValue(
      new NonConsecutiveUploadError('Cannot upload 2026-04. Latest uploaded is 2026-02; next must be 3.'),
    );
    const res = mkRes();
    const next = vi.fn() as unknown as NextFunction;
    await reportJobController.create(baseReq('group_leader'), res, next);
    const err = (next as Mock).mock.calls[0][0] as RouteError;
    expect(err.status).toBe(HttpStatusCodes.CONFLICT);
    expect(err.message).toMatch(/^Cannot upload 2026-04/);
  });
});

describe('ReportJobController.submit', () => {
  const req = (role = 'group_leader'): ISubmitJobReq => ({
    ...throughGateway,
    user: { id: 'u1', role },
    params: { reference: REF },
  } as unknown as ISubmitJobReq);

  const statusFor = async (error: Error) => {
    (reportJobService.submitJob as Mock).mockRejectedValue(error);
    const next = vi.fn() as unknown as NextFunction;
    await reportJobController.submit(req(), mkRes(), next);
    return ((next as Mock).mock.calls[0][0] as RouteError).status;
  };

  it('returns 202 once the ETL has the job, with the callback built from the gateway domain', async () => {
    (reportJobService.submitJob as Mock).mockResolvedValue(undefined);
    const res = mkRes();
    const next = vi.fn() as NextFunction;

    await reportJobController.submit(req(), res, next);

    expect(reportJobService.submitJob).toHaveBeenCalledWith({
      reference: REF, callerId: 'u1', callbackBaseUrl: 'https://stg-api.vistaq.co',
    });
    expect(res.status).toHaveBeenCalledWith(HttpStatusCodes.ACCEPTED);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { reference: REF } });
  });

  it('builds the callback URL from the host when not behind API Gateway', async () => {
    (reportJobService.submitJob as Mock).mockResolvedValue(undefined);
    const { apiGateway: _gateway, ...local } = req() as unknown as Record<string, unknown>;
    const localReq = { ...local, protocol: 'http', get: () => 'localhost:3000' } as unknown as ISubmitJobReq;

    await reportJobController.submit(localReq, mkRes(), vi.fn() as NextFunction);

    expect(reportJobService.submitJob).toHaveBeenCalledWith(
      expect.objectContaining({ callbackBaseUrl: 'http://localhost:3000' }),
    );
  });

  it('returns 403 for non-manager without touching the job', async () => {
    const next = vi.fn() as unknown as NextFunction;
    await reportJobController.submit(req('agent'), mkRes(), next);
    expect(((next as Mock).mock.calls[0][0] as RouteError).status).toBe(HttpStatusCodes.FORBIDDEN);
    expect(reportJobService.submitJob).not.toHaveBeenCalled();
  });

  it('maps another user submitting to 403', async () => {
    expect(await statusFor(new ReportJobForbiddenError())).toBe(HttpStatusCodes.FORBIDDEN);
  });

  it('maps a missing file and a job no longer pending to 409', async () => {
    expect(await statusFor(new ReportFileMissingError())).toBe(HttpStatusCodes.CONFLICT);
    expect(await statusFor(new JobNotPendingError())).toBe(HttpStatusCodes.CONFLICT);
  });

  it('maps a refused ETL kickoff to 502', async () => {
    expect(await statusFor(new EtlKickoffFailedError())).toBe(HttpStatusCodes.BAD_GATEWAY);
  });

  it('maps an unknown reference to 404', async () => {
    expect(await statusFor(new ReportJobNotFoundError())).toBe(HttpStatusCodes.NOT_FOUND);
  });
});

describe('ReportJobController.complete', () => {
  const req = (status: 'success' | 'failed'): ICompleteJobReq => ({
    params: { reference: REF },
    body: status === 'success'
      ? { status, etl_result: { source: 's', records: [] } }
      : { status, error: 'crashed' },
  } as unknown as ICompleteJobReq);

  it('returns 204 on success-path completion', async () => {
    (reportJobService.completeJob as Mock).mockResolvedValue(undefined);
    const res = mkRes();
    const next = vi.fn() as NextFunction;

    await reportJobController.complete(req('success'), res, next);

    expect(reportJobService.completeJob).toHaveBeenCalledWith({
      reference: REF, status: 'success', etlResult: { source: 's', records: [] },
    });
    expect(res.status).toHaveBeenCalledWith(HttpStatusCodes.NO_CONTENT);
  });

  it('returns 204 on failed-path completion', async () => {
    (reportJobService.completeJob as Mock).mockResolvedValue(undefined);
    const res = mkRes();
    const next = vi.fn() as NextFunction;

    await reportJobController.complete(req('failed'), res, next);

    expect(reportJobService.completeJob).toHaveBeenCalledWith({
      reference: REF, status: 'failed', error: 'crashed',
    });
  });

  it('maps ReportJobNotFoundError to 404', async () => {
    (reportJobService.completeJob as Mock).mockRejectedValue(new ReportJobNotFoundError());
    const res = mkRes();
    const next = vi.fn() as unknown as NextFunction;
    await reportJobController.complete(req('success'), res, next);
    const err = (next as Mock).mock.calls[0][0] as RouteError;
    expect(err.status).toBe(HttpStatusCodes.NOT_FOUND);
  });
});

describe('ReportJobController.getById', () => {
  const req = (role: string): IGetJobReq => ({
    user: { id: 'u1', role },
    params: { reference: REF },
  } as unknown as IGetJobReq);

  it('returns 200 with the job', async () => {
    const job = { id: 'j1', reference: REF, status: 'completed' };
    (reportJobService.getJob as Mock).mockResolvedValue(job);
    const res = mkRes();
    const next = vi.fn() as NextFunction;

    await reportJobController.getById(req('group_leader'), res, next);

    expect(reportJobService.getJob).toHaveBeenCalledWith(REF);
    expect(res.status).toHaveBeenCalledWith(HttpStatusCodes.OK);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: job });
  });

  it('returns 403 for non-manager', async () => {
    const res = mkRes();
    const next = vi.fn() as unknown as NextFunction;
    await reportJobController.getById(req('agent'), res, next);
    const err = (next as Mock).mock.calls[0][0] as RouteError;
    expect(err.status).toBe(HttpStatusCodes.FORBIDDEN);
  });

  it('returns 404 when job not found', async () => {
    (reportJobService.getJob as Mock).mockRejectedValue(new ReportJobNotFoundError());
    const res = mkRes();
    const next = vi.fn() as unknown as NextFunction;
    await reportJobController.getById(req('group_leader'), res, next);
    const err = (next as Mock).mock.calls[0][0] as RouteError;
    expect(err.status).toBe(HttpStatusCodes.NOT_FOUND);
  });
});

describe('ReportJobController.retry', () => {
  const req = (role: string): IRetryJobReq => ({
    ...throughGateway,
    user: { id: 'u1', role },
    params: { reference: REF },
  } as unknown as IRetryJobReq);

  it('returns 202 with the reference on success', async () => {
    (reportJobService.retryJob as Mock).mockResolvedValue(undefined);
    const res = mkRes();
    const next = vi.fn() as NextFunction;

    await reportJobController.retry(req('group_leader'), res, next);

    expect(reportJobService.retryJob).toHaveBeenCalledWith(REF, 'https://stg-api.vistaq.co');
    expect(res.status).toHaveBeenCalledWith(HttpStatusCodes.ACCEPTED);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { reference: REF } });
  });

  it('maps JobNotRetryableError to 409 Conflict', async () => {
    (reportJobService.retryJob as Mock).mockRejectedValue(new JobNotRetryableError());
    const res = mkRes();
    const next = vi.fn() as unknown as NextFunction;

    await reportJobController.retry(req('group_leader'), res, next);

    const err = (next as Mock).mock.calls[0][0] as RouteError;
    expect(err.status).toBe(HttpStatusCodes.CONFLICT);
  });

  it('maps a cleared file to 409 and a refused ETL kickoff to 502', async () => {
    const statusFor = async (error: Error) => {
      (reportJobService.retryJob as Mock).mockRejectedValue(error);
      const next = vi.fn() as unknown as NextFunction;
      await reportJobController.retry(req('group_leader'), mkRes(), next);
      return ((next as Mock).mock.calls[0][0] as RouteError).status;
    };

    expect(await statusFor(new ReportFileMissingError())).toBe(HttpStatusCodes.CONFLICT);
    expect(await statusFor(new EtlKickoffFailedError())).toBe(HttpStatusCodes.BAD_GATEWAY);
    expect(await statusFor(new ReportJobNotFoundError())).toBe(HttpStatusCodes.NOT_FOUND);
  });
});
