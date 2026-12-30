# Spec Delta

## ADDED Requirements

### Requirement: Sign-in code email delivery
On a stage that has an email sender configured, the sign-in code email SHALL be sent through the account's SES identity, from that sender. A stage without one SHALL use Cognito's default sender. Staging and production SHALL have a sender configured, so their sign-ins do not count against Cognito's default limit of 50 emails a day for the whole account.

#### Scenario: Production sign-in code
- **WHEN** a user requests a sign-in code on production
- **THEN** the email comes from `VistaQ <no-reply@vistaq.co>` and passes DKIM for `vistaq.co`

#### Scenario: What the email says
- **WHEN** a user requests a sign-in code on a stage with a sender
- **THEN** the VistaQ email shows the code, that it works for 15 minutes, and what to do if they did not ask for it
- **AND** the code alone signs them in, without a second step

#### Scenario: Busy day
- **WHEN** production has already sent 50 sign-in emails today and another user requests a code
- **THEN** that code is still delivered

#### Scenario: Stage without a sender
- **WHEN** a user requests a sign-in code on dev
- **THEN** the email comes from Cognito's default sender

### Requirement: A failed user lookup does not end a sign-in
The system SHALL refuse a request with 503 when it cannot read the caller's user record, and SHALL NOT answer 401, because the app signs people out on a 401.

#### Scenario: Database problem during a session
- **WHEN** a request has a valid token and reading the user record fails
- **THEN** the request is refused with 503, a message that asks the user to try again and no internal detail, and the same token works once the database answers again

## MODIFIED Requirements

### Requirement: Gateway-level authorization
The system SHALL reject requests to protected routes that lack a valid Cognito access token before they reach application code, and SHALL leave the health check, `/openapi.yaml`, `/api/auth/register`, `/api/auth/login`, `/api/auth/login/verify`, `/api/public/*` and `GET /api/events/{eventId}/public` public. The routes the application checks with an API key SHALL also bypass the gateway authorizer: `/api/internal/*`, `POST /api/reports/ingest` and `POST /api/reports/jobs/{reference}/complete`.

#### Scenario: Missing token
- **WHEN** a client calls a protected route without a token
- **THEN** the request is rejected with 401 and the function is not invoked

#### Scenario: Public route
- **WHEN** a client calls `POST /api/auth/login` without a token
- **THEN** the request reaches the function

#### Scenario: Public event link
- **WHEN** a visitor opens `GET /api/events/{eventId}/public` without a token
- **THEN** the application answers with the event if it is public, and with 404 if it is private, cancelled or unknown

#### Scenario: Internal route
- **WHEN** a caller invokes an `/api/internal/*` route with a valid API key and no Cognito token
- **THEN** the request is accepted by the application

#### Scenario: ETL route
- **WHEN** the ETL calls `POST /api/reports/ingest` or `POST /api/reports/jobs/{reference}/complete` with a valid API key and no Cognito token
- **THEN** the request is accepted by the application

#### Scenario: ETL route without the key
- **WHEN** a caller invokes either ETL route without the valid API key
- **THEN** the application rejects the request with 401
