import { randomUUID } from 'crypto';

import type { NextFunction, Request, Response } from 'express';

import { runWithCorrelationId } from '@src/utils/correlation';

// The gateway writes the same id to its request log.
export function correlation(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const id = req.apiGateway?.event.requestContext.requestId ?? randomUUID();
  res.setHeader('x-correlation-id', id);
  runWithCorrelationId(id, next);
}
