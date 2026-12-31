# Spec Delta

## MODIFIED Requirements

### Requirement: Infrastructure is declared in serverless.yml
The system SHALL define every AWS resource a stage needs in `serverless.yml`, with no stage resource created by hand: functions, HTTP API, authorizer, user pool, table, stream mapping, queues and their permissions. Prerequisites SHALL be created outside the stage stack, recorded in the repository and referenced through stage params: the API domain certificates, the SES email identity, and a stage's deploy role and permissions boundary.

#### Scenario: Fresh environment
- **WHEN** the deploy command is run for a stage that does not exist
- **THEN** all resources are created and the API answers its health check

#### Scenario: Removing a stage
- **WHEN** the remove command is run for a stage
- **THEN** the resources created for that stage are deleted

#### Scenario: Shared prerequisite
- **WHEN** a stage's params name an API certificate or an email identity
- **THEN** the stage stack references it and neither creates nor deletes it

## ADDED Requirements

### Requirement: Production stage
The production stage SHALL deploy from the same `serverless.yml`, with retained tables and bucket and a deletion-protected user pool. It SHALL allow only the production frontend origin. It SHALL serve the API on `api.vistaq.co`, with a certificate issued for that name.

#### Scenario: Production frontend origin
- **WHEN** a browser at `https://app.vistaq.co` sends a preflight request to the production API
- **THEN** the response allows that origin

#### Scenario: Other origins
- **WHEN** a browser at `https://stg-appv2.vistaq.co` or on localhost sends a preflight request to the production API
- **THEN** the response does not allow that origin

#### Scenario: Custom domain
- **WHEN** a client connects to the production API's regional domain with the host name `api.vistaq.co` and requests `/health`
- **THEN** the TLS certificate is valid for `api.vistaq.co` and the response is 200

### Requirement: Deploys run in CI
Staging SHALL deploy on every push to `staging`, and production on every push to `main`. Each deploy SHALL run only after lint, type-check and the unit tests pass. It SHALL use an AWS role that trusts only that stage's GitHub environment. Staging SHALL also be deployable by manual dispatch, and production too, but only from the branches its GitHub environment allows. A newer deploy SHALL never cancel one that is running.

#### Scenario: Push to main
- **WHEN** a commit lands on `main`
- **THEN** the production workflow checks and tests it, then deploys the production stage

#### Scenario: Failing tests
- **WHEN** the unit tests fail in a deploy workflow
- **THEN** nothing is deployed

#### Scenario: Dispatch from another branch
- **WHEN** the production workflow is dispatched from a branch the production environment does not allow
- **THEN** GitHub refuses the production environment and nothing is deployed

#### Scenario: Overlapping deploys
- **WHEN** a second production deploy starts while one is running
- **THEN** the second waits until the first finishes

### Requirement: Deploy roles are limited to their stage
Staging and production SHALL each have their own deploy role, which can change only that stage's resources and cannot read or delete stored data directly. A deploy role SHALL be able to write the function role only with the stage's permissions boundary on it. Until a stage's HTTP API id is known, after its first deploy, its role MAY reach other HTTP APIs in the region.

#### Scenario: Role used against the other stage
- **WHEN** the staging deploy role tries to change a production table, function or stack, or the production role a staging one
- **THEN** AWS denies the request

#### Scenario: Function role without the boundary
- **WHEN** a deploy role tries to create the function role without the stage's permissions boundary, or to remove the boundary
- **THEN** AWS denies the request

### Requirement: ETL credentials per stage
The ETL service URL and key SHALL come from per-stage parameters stored in AWS. They SHALL NOT come from the repository, the workflow or the deploying machine's environment. A stage without these parameters SHALL deploy normally and behave as a stage with no ETL.

#### Scenario: Stage with an ETL key
- **WHEN** the stage's ETL key parameter is set and the stage is deployed
- **THEN** the key-authenticated internal routes accept requests that carry that key

#### Scenario: Stage without ETL parameters
- **WHEN** a stage with no ETL parameters is deployed
- **THEN** the deploy succeeds and every key-authenticated internal route answers 401

### Requirement: Requests and failures are logged with a correlation id
Every stage SHALL log each API request with its time, method, path, status and duration, and each server error, failed stream record and failed recompute with its cause. Every line SHALL carry the correlation id of the API request behind it, where there is one. Logs SHALL be kept for 30 days and SHALL NOT contain emails, phone numbers, sign-in codes or tokens.

#### Scenario: Server error
- **WHEN** an API request fails with a server error
- **THEN** the answer has the correlation id in its `x-correlation-id` header, and the request log and the error log each have a line with that id

#### Scenario: The frontend shows the id
- **WHEN** a call from an allowed frontend origin is answered by the API or refused by the gateway
- **THEN** the frontend's code can read the id from the `x-correlation-id` or `apigw-requestid` header

#### Scenario: Points fail after a saved change
- **WHEN** a prospect is saved and awarding its points fails
- **THEN** the error log names the correlation id of the request that saved it

#### Scenario: Error text with personal data
- **WHEN** the cause of an error quotes an email, phone number, sign-in code or token
- **THEN** the logged line shows a placeholder instead

#### Scenario: Refused by the gateway
- **WHEN** the gateway refuses a request before it reaches the application
- **THEN** the request log still has a line for it

### Requirement: Every change leaves a line in the stream log
Every stage SHALL log one line for each prospect and attendance change that reaches the points and figures functions, whether or not it earns anything. The line SHALL name the changed fields and SHALL NOT contain their values.

#### Scenario: A change earns points
- **WHEN** a prospect or attendance change is processed for points
- **THEN** one line has its table, change type, record id, the names of its changed fields, and the activity and points

#### Scenario: A change earns nothing
- **WHEN** a processed change matches no activity, was already awarded, or has no points set
- **THEN** its line shows 0 points and the reason

#### Scenario: Figures updated
- **WHEN** an agent's figures are recounted after a prospect change
- **THEN** a line names the agent, the prospects and the correlation ids of the requests behind them

### Requirement: Tables can be restored
Every DynamoDB table SHALL have point-in-time recovery, so that its data can be restored to any second of the last 35 days.

#### Scenario: Data deleted by mistake
- **WHEN** records are deleted by mistake and this is noticed within 35 days
- **THEN** the table can be restored, as a new table, to the moment before

#### Scenario: A new table
- **WHEN** a table is added to `serverless.yml` without point-in-time recovery
- **THEN** the unit tests fail

### Requirement: Failures reach the owner by email
Each stage SHALL email one address when an API call answers with a server error, when awarding points or recounting figures fails, and when a failure queue holds a message. The address SHALL come from an SSM parameter and never be in the repository.

#### Scenario: Points that could not be awarded
- **WHEN** a change still fails after its last retry and lands in a failure queue
- **THEN** the owner gets an email that names the queue

#### Scenario: Failed record
- **WHEN** a function behind a stream or queue logs an error, while the function itself reports success to Lambda
- **THEN** the owner still gets an email

#### Scenario: Stage without an address
- **WHEN** a stage has no `alarm-email` parameter
- **THEN** it deploys, and its alarms email nobody
