import type {
  Context,
  DynamoDBBatchItemFailure,
  DynamoDBBatchResponse,
  DynamoDBStreamEvent,
} from 'aws-lambda';

import { changeOf, describeChange } from '@src/handlers/stream';
import awardPointsService, {
  type IAwardOutcome,
} from '@src/services/awardPoints.service';
import type { IStreamChange } from '@src/types/stream.types';
import { correlationIdOf, runWithCorrelationId } from '@src/utils/correlation';
import { logError, logInfo } from '@src/utils/logger';

async function award(
  table: string | undefined,
  change: IStreamChange,
): Promise<IAwardOutcome | undefined> {
  if (table === 'Prospects')
    return awardPointsService.handleProspectChange(change);
  if (table === 'CoachingAttendance')
    return awardPointsService.handleAttendanceChange(change);
}

// Records run in shard order and the first failure stops the batch: Lambda
// retries from that record (ReportBatchItemFailures), and the award guards make
// the already-processed ones award nothing on the retry.
export async function handler(
  event: DynamoDBStreamEvent,
  context?: Context,
): Promise<DynamoDBBatchResponse> {
  const batchItemFailures: DynamoDBBatchItemFailure[] = [];
  for (const record of event.Records) {
    const change = changeOf(record);
    const about = describeChange(record, change);
    const correlationId = correlationIdOf(change);
    try {
      await runWithCorrelationId(correlationId, async () => {
        const outcome = await award(about.table, change);
        if (!outcome) return;
        logInfo(outcome.reason ? 'no_points_awarded' : 'points_awarded', {
          ...about,
          ...outcome,
        });
      });
    } catch (error) {
      logError('stream_record_failed', error, {
        correlationId,
        requestId: context?.awsRequestId,
        consumer: 'awardPoints',
        ...about,
        eventId: record.eventID,
      });
      batchItemFailures.push({
        itemIdentifier: record.dynamodb?.SequenceNumber ?? '',
      });
      break;
    }
  }
  return { batchItemFailures };
}
