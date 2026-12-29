import type HttpStatusCodes from '@src/utils/HttpStatusCodes';

/******************************************************************************
                                 Classes
******************************************************************************/

/**
 * Error with status code and message.
 */
export class RouteError extends Error {
  public status: HttpStatusCodes;
  public readonly cause: unknown;

  public constructor(
    status: HttpStatusCodes,
    message: string,
    cause?: unknown,
  ) {
    super(message);
    this.status = status;
    this.cause = cause;
  }
}
