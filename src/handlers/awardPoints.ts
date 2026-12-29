import type {
  Context,
  DynamoDBBatchItemFailure,
  DynamoDBBatchResponse,
  DynamoDBStreamEvent,
} from 'aws-lambda';

import { changeOf, tableOf } from '@src/handlers/stream';
import awardPointsService from '@src/services/awardPoints.service';
import { correlationIdOf, runWithCorrelationId } from '@src/utils/correlation';
import { logError } from '@src/utils/logger';

// Records run in shard order and the first failure stops the batch: Lambda
// retries from that record (ReportBatchItemFailures), and the award guards make
// the already-processed ones award nothing on the retry.
export async function handler(
  event: DynamoDBStreamEvent,
  context?: Context,
): Promise<DynamoDBBatchResponse> {
  const batchItemFailures: DynamoDBBatchItemFailure[] = [];
  for (const record of event.Records) {
    const table = tableOf(record);
    const change = changeOf(record);
    const correlationId = correlationIdOf(change);
    try {
      await runWithCorrelationId(correlationId, async () => {
        if (table === 'Prospects') {
          await awardPointsService.handleProspectChange(change);
        } else if (table === 'CoachingAttendance') {
          await awardPointsService.handleAttendanceChange(change);
        }
      });
    } catch (error) {
      logError('stream_record_failed', error, {
        correlationId,
        requestId: context?.awsRequestId,
        consumer: 'awardPoints',
        table: table ?? undefined,
        change: change.eventName,
        recordId: String((change.newImage ?? change.oldImage)?.id),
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
