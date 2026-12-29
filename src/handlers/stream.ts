import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import type { DynamoDBRecord } from 'aws-lambda';
import { isDeepStrictEqual } from 'util';

import type { TableName } from '@src/constants/tables';
import type { IImage, IStreamChange } from '@src/types/stream.types';
import EnvVars from '@src/utils/env';

type IImageAttributes = Record<string, AttributeValue>;

const CHANGED_BY_EVERY_SAVE = ['correlation_id', 'updated_at'];

/** The base table name from a stream record's source ARN, without the stage prefix. */
export function tableOf(record: DynamoDBRecord): TableName | null {
  const table = record.eventSourceARN?.match(/:table\/([^/]+)\/stream\//)?.[1];
  if (!table?.startsWith(EnvVars.TablePrefix)) return null;
  return table.slice(EnvVars.TablePrefix.length) as TableName;
}

export function changeOf(record: DynamoDBRecord): IStreamChange {
  const images = record.dynamodb ?? {};
  return {
    eventName: record.eventName ?? 'MODIFY',
    oldImage: images.OldImage
      ? unmarshall(images.OldImage as IImageAttributes)
      : undefined,
    newImage: images.NewImage
      ? unmarshall(images.NewImage as IImageAttributes)
      : undefined,
  };
}

function changedFields(before: IImage, after: IImage): string[] {
  return Object.keys({ ...before, ...after })
    .filter(
      (name) =>
        !CHANGED_BY_EVERY_SAVE.includes(name) &&
        !isDeepStrictEqual(before[name], after[name]),
    )
    .sort();
}

/** What a log line may say about a change: names and ids, never a value from the item. */
export function describeChange(record: DynamoDBRecord, change: IStreamChange) {
  const { eventName, oldImage, newImage } = change;
  return {
    table: tableOf(record) ?? undefined,
    change: eventName,
    recordId: String((newImage ?? oldImage)?.id),
    changedFields:
      eventName === 'MODIFY'
        ? changedFields(oldImage ?? {}, newImage ?? {})
        : undefined,
  };
}
