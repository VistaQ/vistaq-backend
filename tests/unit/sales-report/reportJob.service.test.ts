import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Mock } from 'vitest';

import reportJobService from '@src/services/reportJob.service';
import reportJobRepository from '@src/repositories/reportJob.repository';
import salesReportYtdRepository from '@src/repositories/salesReportYtd.repository';
import storageService from '@src/services/storage.service';
import etlService from '@src/services/etl.service';
import {
  EtlKickoffFailedError,
  EtlServiceError,
  JobNotPendingError,
  JobNotRetryableError,
  ReportFileMissingError,
  ReportJobForbiddenError,
  ReportJobNotFoundError,
} from '@src/models/errors/reportJob.errors';
import { NonConsecutiveUploadError } from '@src/models/errors/salesReport.errors';
import type { IReportJob } from '@src/types/reportJob.types';

vi.mock('@src/repositories/reportJob.repository', () => ({
  __esModule: true,
  default: {
    insertJob: vi.fn(), findByReference: vi.fn(),
    markProcessing: vi.fn(), markFailedFrom: vi.fn(),
  },
}));
vi.mock('@src/repositories/salesReportYtd.repository', () => ({
  __esModule: true,
  default: { findLatestUploadedMonth: vi.fn() },
}));
vi.mock('@src/services/storage.service', () => ({
  __esModule: true,
  default: { presignedUpload: vi.fn(), headSize: vi.fn(), signedDownloadUrl: vi.fn() },
}));
vi.mock('@src/services/etl.service', () => ({
  __esModule: true,
  default: { kickoff: vi.fn() },
}));
vi.mock('@src/services/salesReport.service', () => ({
  __esModule: true,
  default: { uploadReport: vi.fn() },
}));

const REF = 'SALES-REPORT-20260502143022873';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const KEY = '2026-05/0b7c2d4e-1f3a-4b5c-8d9e-0a1b2c3d4e5f.xlsx';
const BASE = 'https://stg-apiv2.vistaq.co';
const UPLOAD = { url: 'https://test-reports.s3.ap-southeast-5.amazonaws.com/', fields: { key: KEY } };

const job = (extra: Partial<IReportJob> = {}): IReportJob => ({
  id: 'j1',
  reference: REF,
  uploaded_by: 'u1',
  storage_path: KEY,
  file_name: 'may.xlsx',
  report_year: 2026,
  report_month: 5,
  status: 'pending',
  batch_id: null,
  result: null,
  error_message: null,
  attempts: 0,
  created_at: '2026-12-28T00:00:00.000Z',
  updated_at: '2026-12-28T00:00:00.000Z',
  ...extra,
});

beforeEach(() => {
  vi.resetAllMocks();
  (storageService.signedDownloadUrl as Mock).mockResolvedValue('https://signed/get');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ReportJobService.createJob', () => {
  const start = () =>
    reportJobService.createJob({ uploadedBy: 'u1', fileName: 'may.xlsx', reportYear: 2026, reportMonth: 5 });

  it('signs an upload to a server-generated key, then creates the pending job', async () => {
    (salesReportYtdRepository.findLatestUploadedMonth as Mock).mockResolvedValue(4);
    (storageService.presignedUpload as Mock).mockResolvedValue(UPLOAD);
    (reportJobRepository.insertJob as Mock).mockImplementation(async (data) => job(data));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-05-02T14:30:00.000Z'));

    const result = await start();

    const presign = (storageService.presignedUpload as Mock).mock.calls[0][0];
    expect(presign.key).toMatch(/^2026-05\/[0-9a-f-]{36}\.xlsx$/);
    expect(presign).toMatchObject({ contentType: XLSX, maxBytes: 10 * 1024 * 1024, expiresInSeconds: 900 });
    expect(reportJobRepository.insertJob).toHaveBeenCalledWith({
      uploaded_by: 'u1',
      storage_path: presign.key,
      file_name: 'may.xlsx',
      report_year: 2026,
      report_month: 5,
    });
    expect((storageService.presignedUpload as Mock).mock.invocationCallOrder[0]).toBeLessThan(
      (reportJobRepository.insertJob as Mock).mock.invocationCallOrder[0],
    );
    expect(result).toMatchObject({ reference: REF, upload: UPLOAD, maxBytes: 10 * 1024 * 1024 });
    expect(result.expiresAt).toBe('2026-05-02T14:45:00.000Z');
  });

  it('refuses to skip ahead a month and creates no job', async () => {
    (salesReportYtdRepository.findLatestUploadedMonth as Mock).mockResolvedValue(3);

    await expect(start()).rejects.toBeInstanceOf(NonConsecutiveUploadError);
    expect(storageService.presignedUpload).not.toHaveBeenCalled();
    expect(reportJobRepository.insertJob).not.toHaveBeenCalled();
  });

  it('creates no job when the upload cannot be signed', async () => {
    (salesReportYtdRepository.findLatestUploadedMonth as Mock).mockResolvedValue(null);
    (storageService.presignedUpload as Mock).mockRejectedValue(new Error('no credentials'));

    await expect(start()).rejects.toThrow('ReportJobService.createJob failed');
    expect(reportJobRepository.insertJob).not.toHaveBeenCalled();
  });
});

describe('ReportJobService.submitJob', () => {
  const submit = (callerId = 'u1') =>
    reportJobService.submitJob({ reference: REF, callerId, callbackBaseUrl: BASE });

  it('hands a stored file to the ETL and leaves the job processing', async () => {
    (reportJobRepository.findByReference as Mock).mockResolvedValue(job());
    (storageService.headSize as Mock).mockResolvedValue(8_000_000);
    (reportJobRepository.markProcessing as Mock).mockResolvedValue(true);
    (etlService.kickoff as Mock).mockResolvedValue(undefined);

    await submit();

    expect(storageService.headSize).toHaveBeenCalledWith(KEY);
    expect(reportJobRepository.markProcessing).toHaveBeenCalledWith(REF, 'pending', 1);
    expect(etlService.kickoff).toHaveBeenCalledWith({
      reference: REF,
      fileUrl: 'https://signed/get',
      callbackUrl: `${BASE}/api/reports/jobs/${REF}/complete`,
    });
    expect((reportJobRepository.markProcessing as Mock).mock.invocationCallOrder[0]).toBeLessThan(
      (etlService.kickoff as Mock).mock.invocationCallOrder[0],
    );
    expect(reportJobRepository.markFailedFrom).not.toHaveBeenCalled();
  });

  it('does not settle until the ETL kickoff has finished', async () => {
    (reportJobRepository.findByReference as Mock).mockResolvedValue(job());
    (storageService.headSize as Mock).mockResolvedValue(8_000_000);
    (reportJobRepository.markProcessing as Mock).mockResolvedValue(true);
    let finishKickoff!: () => void;
    (etlService.kickoff as Mock).mockReturnValue(new Promise<void>((resolve) => { finishKickoff = resolve; }));

    let settled = false;
    const pending = submit().then(() => { settled = true; });
    await vi.waitFor(() => expect(etlService.kickoff).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);

    finishKickoff();
    await pending;
    expect(settled).toBe(true);
  });

  it('answers file-missing and leaves the job pending when nothing was uploaded', async () => {
    (reportJobRepository.findByReference as Mock).mockResolvedValue(job());
    (storageService.headSize as Mock).mockResolvedValue(null);

    await expect(submit()).rejects.toBeInstanceOf(ReportFileMissingError);
    expect(reportJobRepository.markProcessing).not.toHaveBeenCalled();
    expect(etlService.kickoff).not.toHaveBeenCalled();
  });

  it.each([
    'ETL_SERVICE_URL and ETL_API_KEY are not set',
    'ETL service request failed: ECONNREFUSED',
    'ETL service did not answer within 10 seconds',
    'ETL service returned 503: unavailable',
  ])('marks the job failed with the reason when the ETL cannot take it (%s)', async (reason) => {
    (reportJobRepository.findByReference as Mock).mockResolvedValue(job());
    (storageService.headSize as Mock).mockResolvedValue(8_000_000);
    (reportJobRepository.markProcessing as Mock).mockResolvedValue(true);
    (etlService.kickoff as Mock).mockRejectedValue(new EtlServiceError(reason));
    (reportJobRepository.markFailedFrom as Mock).mockResolvedValue(true);

    await expect(submit()).rejects.toBeInstanceOf(EtlKickoffFailedError);
    expect(reportJobRepository.markFailedFrom).toHaveBeenCalledWith(REF, 'processing', reason);
  });

  it('keeps the outcome when the ETL callback settled the job during a slow kickoff', async () => {
    (reportJobRepository.findByReference as Mock).mockResolvedValue(job());
    (storageService.headSize as Mock).mockResolvedValue(8_000_000);
    (reportJobRepository.markProcessing as Mock).mockResolvedValue(true);
    (etlService.kickoff as Mock).mockRejectedValue(new EtlServiceError('ETL service did not answer within 10 seconds'));
    (reportJobRepository.markFailedFrom as Mock).mockResolvedValue(false);

    await expect(submit()).resolves.toBeUndefined();
  });

  it('refuses a user other than the uploader and changes nothing', async () => {
    (reportJobRepository.findByReference as Mock).mockResolvedValue(job());

    await expect(submit('u2')).rejects.toBeInstanceOf(ReportJobForbiddenError);
    expect(storageService.headSize).not.toHaveBeenCalled();
    expect(reportJobRepository.markProcessing).not.toHaveBeenCalled();
  });

  it('refuses a job that is no longer pending and changes nothing', async () => {
    (reportJobRepository.findByReference as Mock).mockResolvedValue(job({ status: 'processing', attempts: 1 }));

    await expect(submit()).rejects.toBeInstanceOf(JobNotPendingError);
    expect(reportJobRepository.markProcessing).not.toHaveBeenCalled();
  });

  it('refuses the second of two concurrent submits without a second kickoff', async () => {
    (reportJobRepository.findByReference as Mock).mockResolvedValue(job());
    (storageService.headSize as Mock).mockResolvedValue(8_000_000);
    (reportJobRepository.markProcessing as Mock).mockResolvedValue(false);

    await expect(submit()).rejects.toBeInstanceOf(JobNotPendingError);
    expect(etlService.kickoff).not.toHaveBeenCalled();
  });

  it('answers not-found for an unknown reference', async () => {
    (reportJobRepository.findByReference as Mock).mockResolvedValue(null);

    await expect(submit()).rejects.toBeInstanceOf(ReportJobNotFoundError);
  });
});

describe('ReportJobService.retryJob', () => {
  const failedJob = () => job({ status: 'failed', attempts: 1, error_message: 'ETL down' });
  const retry = () => reportJobService.retryJob(REF, BASE);

  it('answers file-missing and leaves the job failed when the file was cleared', async () => {
    (reportJobRepository.findByReference as Mock).mockResolvedValue(failedJob());
    (storageService.headSize as Mock).mockResolvedValue(null);

    await expect(retry()).rejects.toBeInstanceOf(ReportFileMissingError);
    expect(reportJobRepository.markProcessing).not.toHaveBeenCalled();
    expect(etlService.kickoff).not.toHaveBeenCalled();
  });

  it('returns the job to failed with the new reason while the ETL is down', async () => {
    (reportJobRepository.findByReference as Mock).mockResolvedValue(failedJob());
    (storageService.headSize as Mock).mockResolvedValue(8_000_000);
    (reportJobRepository.markProcessing as Mock).mockResolvedValue(true);
    (etlService.kickoff as Mock).mockRejectedValue(new EtlServiceError('ETL service returned 503: still down'));
    (reportJobRepository.markFailedFrom as Mock).mockResolvedValue(true);

    await expect(retry()).rejects.toBeInstanceOf(EtlKickoffFailedError);
    expect(reportJobRepository.markProcessing).toHaveBeenCalledWith(REF, 'failed', 2);
    expect(reportJobRepository.markFailedFrom).toHaveBeenCalledWith(
      REF, 'processing', 'ETL service returned 503: still down',
    );
  });

  it('leaves the job processing once the ETL accepts it', async () => {
    (reportJobRepository.findByReference as Mock).mockResolvedValue(failedJob());
    (storageService.headSize as Mock).mockResolvedValue(8_000_000);
    (reportJobRepository.markProcessing as Mock).mockResolvedValue(true);
    (etlService.kickoff as Mock).mockResolvedValue(undefined);

    await retry();

    expect(reportJobRepository.markProcessing).toHaveBeenCalledWith(REF, 'failed', 2);
    expect(etlService.kickoff).toHaveBeenCalledTimes(1);
    expect(reportJobRepository.markFailedFrom).not.toHaveBeenCalled();
  });

  it('refuses a job that is not failed', async () => {
    (reportJobRepository.findByReference as Mock).mockResolvedValue(job({ status: 'processing' }));

    await expect(retry()).rejects.toBeInstanceOf(JobNotRetryableError);
    expect(storageService.headSize).not.toHaveBeenCalled();
  });

  it('refuses a retry that lost the race to another one', async () => {
    (reportJobRepository.findByReference as Mock).mockResolvedValue(failedJob());
    (storageService.headSize as Mock).mockResolvedValue(8_000_000);
    (reportJobRepository.markProcessing as Mock).mockResolvedValue(false);

    await expect(retry()).rejects.toBeInstanceOf(JobNotRetryableError);
    expect(etlService.kickoff).not.toHaveBeenCalled();
  });
});
