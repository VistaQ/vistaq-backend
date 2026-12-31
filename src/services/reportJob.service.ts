import { randomUUID } from 'crypto';

import {
  EtlKickoffFailedError,
  JobNotPendingError,
  JobNotRetryableError,
  ReportFileMissingError,
  ReportJobForbiddenError,
  ReportJobNotFoundError,
} from '@src/models/errors/reportJob.errors';
import { NonConsecutiveUploadError } from '@src/models/errors/salesReport.errors';
import reportJobRepository from '@src/repositories/reportJob.repository';
import salesReportYtdRepository from '@src/repositories/salesReportYtd.repository';
import etlService from '@src/services/etl.service';
import salesReportService from '@src/services/salesReport.service';
import storageService from '@src/services/storage.service';
import type {
  ICompleteJobParams,
  ICreateJobParams,
  IReportJob,
  IReportUpload,
  ISubmitJobParams,
} from '@src/types/reportJob.types';
import type { IEtlResult } from '@src/types/salesReport.types';
import EnvVars from '@src/utils/env';
import { handleServiceError } from '@src/utils/errorHandlers';

const SIGNED_URL_TTL_SECONDS = 600; // 10 min — covers ETL pull + processing safety margin
const UPLOAD_TTL_SECONDS = 15 * 60;
const XLSX_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

class ReportJobService {
  async createJob(params: ICreateJobParams): Promise<IReportUpload> {
    try {
      // Only skipping ahead is blocked. Re-uploading the latest or an earlier
      // month corrects data: the upsert on (user, year, month) replaces it.
      const latest = await salesReportYtdRepository.findLatestUploadedMonth(
        params.reportYear,
      );
      if (latest !== null && params.reportMonth > latest + 1) {
        const reqMonth = String(params.reportMonth).padStart(2, '0');
        const latestMonth = String(latest).padStart(2, '0');
        const nextAllowed = String(latest + 1).padStart(2, '0');
        throw new NonConsecutiveUploadError(
          `Cannot upload ${params.reportYear}-${reqMonth}. Latest uploaded is ${params.reportYear}-${latestMonth}; cannot skip ahead — next allowed is ${params.reportYear}-${nextAllowed} or any earlier month.`,
        );
      }

      const storagePath = `${params.reportYear}-${String(params.reportMonth).padStart(2, '0')}/${randomUUID()}.xlsx`;
      const expiresAt = new Date(
        Date.now() + UPLOAD_TTL_SECONDS * 1000,
      ).toISOString();
      const upload = await storageService.presignedUpload({
        key: storagePath,
        contentType: XLSX_CONTENT_TYPE,
        maxBytes: EnvVars.ReportFileMaxBytes,
        expiresInSeconds: UPLOAD_TTL_SECONDS,
      });

      const job = await reportJobRepository.insertJob({
        uploaded_by: params.uploadedBy,
        storage_path: storagePath,
        file_name: params.fileName,
        report_year: params.reportYear,
        report_month: params.reportMonth,
      });

      return {
        reference: job.reference,
        upload,
        expiresAt,
        maxBytes: EnvVars.ReportFileMaxBytes,
      };
    } catch (error) {
      if (error instanceof NonConsecutiveUploadError) throw error;
      return handleServiceError('ReportJobService.createJob', error);
    }
  }

  async submitJob(params: ISubmitJobParams): Promise<void> {
    try {
      const job = await reportJobRepository.findByReference(params.reference);
      if (!job)
        throw new ReportJobNotFoundError(`Job ${params.reference} not found`);
      if (job.uploaded_by !== params.callerId) {
        throw new ReportJobForbiddenError();
      }
      if (job.status !== 'pending') {
        throw new JobNotPendingError(
          `Job is in status '${job.status}'; only 'pending' jobs can be submitted`,
        );
      }

      const handedOff = await this.handOff(
        job,
        'pending',
        params.callbackBaseUrl,
      );
      if (!handedOff) {
        throw new JobNotPendingError('Job has already been submitted');
      }
    } catch (error) {
      if (
        error instanceof ReportJobNotFoundError ||
        error instanceof ReportJobForbiddenError ||
        error instanceof JobNotPendingError ||
        error instanceof ReportFileMissingError ||
        error instanceof EtlKickoffFailedError
      ) {
        throw error;
      }
      return handleServiceError('ReportJobService.submitJob', error);
    }
  }

  async completeJob(params: ICompleteJobParams): Promise<void> {
    try {
      const job = await reportJobRepository.findByReference(params.reference);
      if (!job)
        throw new ReportJobNotFoundError(`Job ${params.reference} not found`);

      if (params.status === 'failed') {
        await reportJobRepository.markFailed(
          job.reference,
          params.error ?? 'Unknown ETL failure',
        );
        return;
      }

      if (!params.etlResult) {
        throw new Error('etlResult required when status=success');
      }

      // Reuse the existing persistence layer; idempotent on (user, year, month).
      // Year/month live on the report_jobs row (captured at upload time) and are
      // passed as siblings of etlResult — the ETL itself is unaware of them.
      const result = await salesReportService.uploadReport({
        etlResult: params.etlResult as IEtlResult,
        uploadedBy: job.uploaded_by,
        reportYear: job.report_year,
        reportMonth: job.report_month,
      });

      await reportJobRepository.markCompleted(
        job.reference,
        result.batchId,
        result,
      );
    } catch (error) {
      if (error instanceof ReportJobNotFoundError) throw error;
      return handleServiceError('ReportJobService.completeJob', error);
    }
  }

  async retryJob(reference: string, callbackBaseUrl: string): Promise<void> {
    try {
      const job = await reportJobRepository.findByReference(reference);
      if (!job) throw new ReportJobNotFoundError(`Job ${reference} not found`);
      if (job.status !== 'failed') {
        throw new JobNotRetryableError(
          `Job is in status '${job.status}'; only 'failed' jobs can be retried`,
        );
      }

      const handedOff = await this.handOff(job, 'failed', callbackBaseUrl);
      if (!handedOff) {
        throw new JobNotRetryableError('Job is already being retried');
      }
    } catch (error) {
      if (
        error instanceof ReportJobNotFoundError ||
        error instanceof JobNotRetryableError ||
        error instanceof ReportFileMissingError ||
        error instanceof EtlKickoffFailedError
      ) {
        throw error;
      }
      return handleServiceError('ReportJobService.retryJob', error);
    }
  }

  async getJob(reference: string): Promise<IReportJob> {
    try {
      const job = await reportJobRepository.findByReference(reference);
      if (!job) throw new ReportJobNotFoundError(`Job ${reference} not found`);
      return job;
    } catch (error) {
      if (error instanceof ReportJobNotFoundError) throw error;
      return handleServiceError('ReportJobService.getJob', error);
    }
  }

  /**
   * Moves the job from `from` to processing and awaits the ETL kickoff, since
   * Lambda freezes after the response. Returns false when the job left `from`.
   */
  private async handOff(
    job: IReportJob,
    from: 'pending' | 'failed',
    callbackBaseUrl: string,
  ): Promise<boolean> {
    try {
      if ((await storageService.headSize(job.storage_path)) === null) {
        throw new ReportFileMissingError();
      }
      const fileUrl = await storageService.signedDownloadUrl(
        job.storage_path,
        SIGNED_URL_TTL_SECONDS,
      );

      const moved = await reportJobRepository.markProcessing(
        job.reference,
        from,
        job.attempts + 1,
      );
      if (!moved) return false;

      try {
        await etlService.kickoff({
          reference: job.reference,
          fileUrl,
          callbackUrl: `${callbackBaseUrl}/api/reports/jobs/${job.reference}/complete`,
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        // A slow kickoff can race the ETL callback; a job it settled stays so.
        const failed = await reportJobRepository.markFailedFrom(
          job.reference,
          'processing',
          reason,
        );
        if (failed) throw new EtlKickoffFailedError();
      }
      return true;
    } catch (error) {
      if (
        error instanceof ReportFileMissingError ||
        error instanceof EtlKickoffFailedError
      ) {
        throw error;
      }
      return handleServiceError('ReportJobService.handOff', error);
    }
  }
}

export const reportJobService = new ReportJobService();
export default reportJobService;
