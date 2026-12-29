# Logging and Observability

* Two logs per stage, both in CloudWatch and kept 30 days (`logRetentionInDays`):
  * the **request log**, one line per API call, written by the gateway (`provider.logs.httpApi` in `serverless.yml`);
  * the **error log**, one JSON line per server error, failed stream record or skipped award, written by the functions.
* Write only through `logError` and `logWarning` in `src/utils/logger.ts`. Do NOT add `console.*`, Pino, Sentry or another service unless told.

## Correlation ID

* Every line has a `correlationId`: the gateway's id for the API request. The `correlation` middleware sends it back as `x-correlation-id` and keeps it for the length of the request.
* Writes to a table with a stream consumer save it on the item as `correlation_id`, so a failure while awarding points or recomputing figures names the request that caused it. A new write to such a table must do the same.
* A delete saves nothing, so its stream records have no `correlationId`. Search for the `recordId` instead: it is in the path of the DELETE request.
* `requestId` is the Lambda invocation, which finds its START and REPORT lines.

## What to log

* Server errors are logged once, in the central error handler, not in each layer. Client errors (4xx) are only in the request log.
* Name the event in snake case (`stream_record_failed`) and pass ids as fields. Never pass a name, email, phone number, request body or token.
* `redact` masks emails, phone numbers, sign-in codes and tokens inside error messages. It is a safety net for text we did not write, not a reason to pass such values.
* Never put personal data in a URL path: the gateway logs the path as it is.
