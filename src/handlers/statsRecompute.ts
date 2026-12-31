import type {
  Context,
  SQSBatchItemFailure,
  SQSBatchResponse,
  SQSEvent,
} from 'aws-lambda';

import activityStatsService, {
  type IRecomputeMessage,
} from '@src/services/activityStats.service';
import { logError, logInfo } from '@src/utils/logger';

// Messages are grouped by agent so each agent recomputes once per batch. When
// an agent fails, all of its messages are reported so the FIFO group keeps its
// order on the retry; other agents are unaffected.
export async function handler(
  event: SQSEvent,
  context?: Context,
): Promise<SQSBatchResponse> {
  const batchItemFailures: SQSBatchItemFailure[] = [];
  const byAgent = new Map<
    string,
    { messageIds: string[]; prospectIds: string[]; correlationIds: string[] }
  >();
  for (const record of event.Records) {
    try {
      const body = JSON.parse(record.body) as IRecomputeMessage;
      const entry = byAgent.get(body.agent_id) ?? {
        messageIds: [],
        prospectIds: [],
        correlationIds: [],
      };
      entry.messageIds.push(record.messageId);
      entry.prospectIds.push(...(body.prospect_ids ?? []));
      if (body.correlation_id) entry.correlationIds.push(body.correlation_id);
      byAgent.set(body.agent_id, entry);
    } catch (error) {
      logError('queue_message_failed', error, {
        requestId: context?.awsRequestId,
        consumer: 'statsRecompute',
        messageId: record.messageId,
      });
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }

  await Promise.all(
    Array.from(byAgent.entries()).map(async ([agentId, entry]) => {
      try {
        await activityStatsService.recompute(agentId, entry.prospectIds);
        logInfo('figures_updated', {
          correlationIds: entry.correlationIds,
          agentId,
          recordIds: entry.prospectIds,
        });
      } catch (error) {
        logError('recompute_failed', error, {
          requestId: context?.awsRequestId,
          consumer: 'statsRecompute',
          agentId,
          recordIds: entry.prospectIds,
          correlationIds: entry.correlationIds,
        });
        batchItemFailures.push(
          ...entry.messageIds.map((itemIdentifier) => ({ itemIdentifier })),
        );
      }
    }),
  );
  return { batchItemFailures };
}
