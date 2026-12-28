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
Staging SHALL deploy on every push to `staging`, and production on every push to `main`. Each deploy SHALL run only after lint, type-check and the unit tests pass. It SHALL use an AWS role that trusts only that stage's GitHub environment. Production SHALL also be deployable by manual dispatch, but only from `main` or `staging`. A newer deploy SHALL never cancel one that is running.

#### Scenario: Push to main
- **WHEN** a commit lands on `main`
- **THEN** the production workflow checks and tests it, then deploys the production stage

#### Scenario: Failing tests
- **WHEN** the unit tests fail in a deploy workflow
- **THEN** nothing is deployed

#### Scenario: Dispatch from another branch
- **WHEN** the production workflow is dispatched from a branch other than `main` or `staging`
- **THEN** GitHub refuses the production environment and nothing is deployed

#### Scenario: Overlapping deploys
- **WHEN** a second production deploy starts while one is running
- **THEN** the second waits until the first finishes

### Requirement: Production deploy role is limited to production
The production deploy role SHALL be able to change only production's own resources, and SHALL NOT be able to read or delete stored data directly. It SHALL be able to create the function role only with the production permissions boundary on it. Until the HTTP API's id is known, after the first deploy, the role MAY reach other HTTP APIs in the region.

#### Scenario: Production role used against another stage
- **WHEN** the production deploy role tries to change a staging table, function or user pool
- **THEN** AWS denies the request

#### Scenario: Function role without the boundary
- **WHEN** the production deploy role tries to create the function role without the production permissions boundary, or to remove the boundary
- **THEN** AWS denies the request

### Requirement: ETL credentials per stage
The ETL service URL and key SHALL come from per-stage parameters stored in AWS. They SHALL NOT come from the repository, the workflow or the deploying machine's environment. A stage without these parameters SHALL deploy normally and behave as a stage with no ETL.

#### Scenario: Stage with an ETL key
- **WHEN** the stage's ETL key parameter is set and the stage is deployed
- **THEN** the key-authenticated internal routes accept requests that carry that key

#### Scenario: Stage without ETL parameters
- **WHEN** a stage with no ETL parameters is deployed
- **THEN** the deploy succeeds and every key-authenticated internal route answers 401
