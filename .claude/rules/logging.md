# Logging and Observability

* Three logs per stage, all in CloudWatch and kept 30 days (`logRetentionInDays`):
  * the **request log**, one line per API call, written by the gateway (`provider.logs.httpApi` in `serverless.yml`);
  * the **stream log**, one JSON line per change that reaches the points and figures functions;
  * the **error log**, one JSON line per server error, failed stream record or skipped award, written by the functions.
* Write only through `logError`, `logWarning` and `logInfo` in `src/utils/logger.ts`. Do NOT add `console.*`, Pino, Sentry or another service unless told.

## Correlation ID

* Every line has a `correlationId`: the gateway's id for the API request. The `correlation` middleware sends it back as `x-correlation-id` and keeps it for the length of the request.
* Writes to a table with a stream consumer save it on the item as `correlation_id`, so a failure while awarding points or recomputing figures names the request that caused it. A new write to such a table must do the same.
* A delete saves nothing, so its stream records have no `correlationId`. Search for the `recordId` instead: it is in the path of the DELETE request.
* `requestId` is the Lambda invocation, which finds its START and REPORT lines.

## Stream log

* Every stream record leaves one line, whatever happens to it: `points_awarded`, `no_points_awarded` with a `reason`, or `stream_record_failed` for the points; `figures_queued` for the figures. `figures_updated` follows when an agent's figures are recounted, and can cover several changes.
* A new outcome in `awardPoints.service.ts` must return its own `reason`, so that a change that earns nothing can be explained.
* `describeChange` in `src/handlers/stream.ts` gives the table, change, `recordId` and `changedFields`. Log a change only through it. `changedFields` has names, never values: `redact` cannot recognise a person's name or an address, so an item or its values must never be logged.
* `changedFields` is only on a `MODIFY`, and leaves out `correlation_id` and `updated_at`, which every save changes.

## What to log

* Server errors are logged once, in the central error handler, not in each layer. Client errors (4xx) are only in the request log.
* `logInfo` is for the stream log only. The request log already has every API call.
* Name the event in snake case (`stream_record_failed`) and pass ids as fields. Never pass a name, email, phone number, request body or token.
* An `error` line from a function that a stream or queue calls sets off an alarm that emails the owner. Use `logWarning` for what needs no action, and give a new function of that kind its own metric filter in `serverless.yml` (a unit test fails until it has one).
* `redact` masks emails, phone numbers, sign-in codes and tokens inside error messages. It is a safety net for text we did not write, not a reason to pass such values.
* Never put personal data in a URL path: the gateway logs the path as it is.
