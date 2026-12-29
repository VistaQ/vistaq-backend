import type {
  Context,
  DynamoDBBatchResponse,
  DynamoDBStreamEvent,
} from 'aws-lambda';

import { changeOf } from '@src/handlers/stream';
import activityStatsService from '@src/services/activityStats.service';
import { correlationIdOf } from '@src/utils/correlation';
import { logError } from '@src/utils/logger';

export async function handler(
  event: DynamoDBStreamEvent,
  context?: Context,
): Promise<DynamoDBBatchResponse> {
  try {
    await activityStatsService.enqueue(
      event.Records.map((record) => ({
        eventId: record.eventID ?? '',
        change: changeOf(record),
      })),
    );
    return { batchItemFailures: [] };
  } catch (error) {
    const changes = event.Records.map(changeOf);
    logError('stream_batch_failed', error, {
      requestId: context?.awsRequestId,
      consumer: 'statsStream',
      correlationIds: changes.flatMap((change) => correlationIdOf(change) ?? []),
      recordIds: changes.map((change) =>
        String((change.newImage ?? change.oldImage)?.id),
      ),
    });
    // Queueing is all or nothing per batch; FIFO deduplication drops the
    // messages that did get through when the batch is retried.
    return {
      batchItemFailures: [
        { itemIdentifier: event.Records[0]?.dynamodb?.SequenceNumber ?? '' },
      ],
    };
  }
}
