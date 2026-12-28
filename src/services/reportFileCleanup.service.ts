import reportJobRepository from '@src/repositories/reportJob.repository';
import storageService from '@src/services/storage.service';
import { handleServiceError } from '@src/utils/errorHandlers';

/******************************************************************************
                          ReportFileCleanupService

  Deletes from the reports bucket the xlsx files of completed report jobs past
  the retention window, and of uploads left pending past a day (those jobs are
  marked failed first), then blanks each job's storage_path so the same files
  are not queued again. A failed chunk is counted and the loop continues.
******************************************************************************/

const RETENTION_DAYS = 30;
const PENDING_UPLOAD_DAYS = 1;
const NOT_SUBMITTED = 'Upload was not submitted';
const MS_PER_DAY = 24 * 60 * 60 * 1000;
// Small chunks keep one failed delete from blocking many files.
const REMOVE_CHUNK_SIZE = 100;

export interface ICleanupResult {
  deletedCount: number;
  failedCount: number;
  abandonedCount: number;
}

const daysAgo = (now: number, days: number): string =>
  new Date(now - days * MS_PER_DAY).toISOString();

class ReportFileCleanupService {
  /**
   * Never throws on per-chunk failures so the scheduler retries naturally on
   * the next tick. Query failures are wrapped via `handleServiceError`.
   */
  async cleanupOldReportFiles(): Promise<ICleanupResult> {
    try {
      const now = Date.now();
      const completed = await reportJobRepository.findJobFilesOlderThan(
        'completed',
        daysAgo(now, RETENTION_DAYS),
      );
      const pending = await reportJobRepository.findJobFilesOlderThan(
        'pending',
        daysAgo(now, PENDING_UPLOAD_DAYS),
      );

      // Marked before the delete, so a job submitted meanwhile keeps its file.
      // A mark that errors (null) leaves the job pending for the next run.
      const marked = await Promise.all(
        pending.map((job) =>
          reportJobRepository
            .markFailedFrom(job.reference, 'pending', NOT_SUBMITTED)
            .catch(() => null),
        ),
      );
      const abandoned = pending.filter((_, i) => marked[i] === true);

      const candidates = [...completed, ...abandoned];
      let deletedCount = 0;
      let failedCount = marked.filter((result) => result === null).length;

      for (let i = 0; i < candidates.length; i += REMOVE_CHUNK_SIZE) {
        const chunk = candidates.slice(i, i + REMOVE_CHUNK_SIZE);
        const paths = chunk.map((c) => c.storage_path);
        const references = chunk.map((c) => c.reference);

        try {
          await storageService.remove(paths);
          await reportJobRepository.clearStoragePaths(references);
          deletedCount += chunk.length;
        } catch {
          failedCount += chunk.length;
        }
      }

      return { deletedCount, failedCount, abandonedCount: abandoned.length };
    } catch (error) {
      return handleServiceError(
        'ReportFileCleanupService.cleanupOldReportFiles',
        error,
      );
    }
  }
}

export const reportFileCleanupService = new ReportFileCleanupService();
export default reportFileCleanupService;
