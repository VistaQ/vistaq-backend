import { AsyncLocalStorage } from 'async_hooks';

import type { IStreamChange } from '@src/types/stream.types';

const storage = new AsyncLocalStorage<string | undefined>();

export function runWithCorrelationId<T>(
  id: string | undefined,
  work: () => T,
): T {
  return storage.run(id, work);
}

/** The API request behind the current work, or undefined when there is none. */
export function currentCorrelationId(): string | undefined {
  return storage.getStore();
}

/** The API request behind a saved change. A delete saves none: its old image names the request before it. */
export function correlationIdOf(change: IStreamChange): string | undefined {
  const id =
    change.eventName === 'REMOVE' ? undefined : change.newImage?.correlation_id;
  return typeof id === 'string' ? id : undefined;
}
