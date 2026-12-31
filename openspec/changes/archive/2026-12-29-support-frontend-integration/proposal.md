# Proposal

## Why

The frontend is moving to this API. Two gaps would make it worse than what users have today:
- **Session length:** an access token lasts 15 minutes, and the API has no route to refresh it. Users would need a new emailed code every 15 minutes.
- **Own attendance:** the coaching list returns only counts. An agent's screen shows whether they joined each session, which would take one extra request per session.

## What Changes

- Access and ID tokens last 12 hours.
- Each item of `GET /coaching-sessions` gains `my_attendance`: the caller's own status, or null.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `cognito-authentication`: how long a sign-in lasts.
- `record-listing`: the coaching list carries the caller's own attendance.

## Impact

- **Code:** the coaching session service and repository, and `openapi.yaml` with its generated types.
- **Config:** the user pool client's token validity in `serverless.yml`. It updates in place.
- **Frontend:** additive. It keeps only the access token and needs no refresh logic.
