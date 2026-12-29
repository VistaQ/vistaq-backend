# Design

## Context

- **Shared account.** Dev and staging run as `vistaq-dev` and `vistaq-staging` in ap-southeast-5, in the same account production will use.
  - Lambda concurrency (10), SES sending, and Cognito's default email cap (50 a day) are all counted per account. All three stages share them.
- **Production parameters today.** The `production` param block in `serverless.yml` sets only `tablePrefix`.
- **Retained resources.** In production, as in staging, the tables and bucket are `Retain` and the user pool has deletion protection. If the first create rolls back, they are left behind and every retry fails. This happened on staging, as the comment in `staging.yml` records.
- **Old production.** `api.vistaq.co` still serves the old Vercel API (`/health` answers 200).
  - vistaq.co's DNS is on Vercel. Its CAA records allow amazon.com.
  - The only ACM certificate in the region is for `stg-api.vistaq.co`.
- **Production workflow.** `.github/workflows/production.yml` is still the Vercel and Supabase deploy.
  - The `production` GitHub environment has no branch policy and no AWS variables.
  - There is no production deploy role yet, and staging's, `vistaq-backend-deploy-staging`, has `AdministratorAccess`.
- **SES.** The user pool's email config reads `${env:SES_SOURCE_ARN}` and `${env:SES_FROM_ADDRESS}`. Neither is set anywhere, so every pool uses `COGNITO_DEFAULT`.
  - Cognito sends email OTP with that default today: dev issued an `EMAIL_OTP` challenge on 2026-12-07.
  - Cognito's Region table lists Malaysia as an *Alternate Region* pool. For `DEVELOPER` sending it needs an identity in the first listed SES region, Asia Pacific (Sydney), and the identity must trust Cognito's service principal for ap-southeast-5.
  - SES is in the sandbox in ap-southeast-2, ap-southeast-1 and ap-southeast-5, with no identities.
- **Report upload.** `POST /api/reports/jobs` takes a multipart xlsx through multer and stores it in `ReportsBucket`.
  - API Gateway passes binary bodies to Lambda base64-encoded, inside Lambda's 6 MB invoke limit, so files above about 4 MB never arrive.
  - The job's ETL kickoff is `void this.kickoffEtl(...)` after the response. Lambda freezes the environment once the handler returns, so the kickoff may never run.
  - A failed kickoff on retry leaves the job `processing` forever.
  - The ETL callback URL is built from the incoming request (`baseUrlOf`), because `BACKEND_BASE_URL` was removed.
- **ETL variables.** `serverless.yml` stopped passing `ETL_SERVICE_URL` and `ETL_API_KEY` in b501ca5. No deployed stage can authenticate the ETL, and the interim manual `/reports/ingest` is unusable.
- **Audit.** `npm audit --omit=dev` reported 6 advisories when this change was written, and 7 by 2026-12-24 (semver under jsonwebtoken). `npm audit fix` without `--force` resolves all of them within the existing semver ranges.

## Goals / Non-Goals

**Goals:**
- A production stack that is deployed, has reference data loaded, has been checked end to end through its own domain, and is reachable only by the production frontend. The cutover then becomes a DNS record and a merge.
- Each step that waits on an AWS review or a DNS change starts first, so those waits run alongside the code work.

**Non-Goals:**
- The cutover itself: DNS at Vercel, merging to `main`, the frontend release, and migrating Supabase data.
- A separate AWS account for production.
- An audit gate in CI.
- A scheduler for the report-file cleanup.
- Building the HTTP ETL.
- Reserved concurrency.

## Decisions

### D1. The production domain is created in the stack, and DNS waits for the cutover

- **Params.** `production` gets these params, using the same `HasApiDomain` resources staging uses:
  - `allowedOrigins: [https://app.vistaq.co]`;
  - `apiDomainName: api.vistaq.co`;
  - `apiCertificateArn`: a new DNS-validated certificate in ap-southeast-5.
- **No conflict before the cutover.** API Gateway only needs an issued certificate to create the custom domain. Vercel keeps answering for `api.vistaq.co` until the cutover changes that record into a CNAME to the regional domain name.
- **Testing before the cutover.** The production API can be tested on its own domain early, with `curl --resolve api.vistaq.co:443:<regional IP>`.
- **Rejected alternative:** a temporary host such as `prod-api.vistaq.co`. It needs another certificate, and the frontend would test against a name that later disappears.

### D2. The first production deploy must succeed in one attempt

A rollback on first create leaves the retained tables, bucket and user pool behind (see Context), so the first deploy only includes resources that are known to be ready:
1. Check that the certificate is `ISSUED` before `apiCertificateArn` is added.
2. Run `npx sls package --stage production` first, and inspect the template.
3. Deploy the first time on `COGNITO_DEFAULT`, without `emailFrom`. SES is added in a later update. A change to `UserPool.EmailConfiguration` is "No interruption" in CloudFormation, so that update is safe. It also keeps the SES production-access review off the critical path.
4. Rehearse the deploy role on a throwaway stage first (D3). A permission it lacks would otherwise show up as a rollback here.

### D3. The production workflow mirrors staging

- **Workflow.** `production.yml` becomes `staging.yml` with the stage changed:
  - runs on a push to `main`, plus `workflow_dispatch`;
  - concurrency group `deploy-production` with `cancel-in-progress: false`;
  - `npm ci`, `npm run verify`, `npm test`;
  - `aws-actions/configure-aws-credentials` with `vars.AWS_DEPLOY_ROLE_ARN`;
  - `npx sls deploy --stage production`.
- **Role.** The new `vistaq-deploy-production` trusts `repo:VistaQ/vistaq-backend:environment:production` through the existing GitHub OIDC provider. `infra/deploy-role.yml` creates it, one stack per stage, together with a permissions boundary for the stage's functions.
  - **Limits.** It can change only resources named for its stage (`vistaq-production-*`, `prod_vistaq_*`, `api.vistaq.co`). It cannot read table data, report files or users, and it cannot delete the stack, a table, the reports bucket or the user pool.
  - **User pool.** Its id is random, so the role is limited by the `STAGE` tag that Serverless puts on every stack.
  - **HTTP API.** Its id is random too, and AWS does not document that an HTTP API's routes and integrations inherit its tags. So the role reaches every HTTP API in the region until `HttpApiId` is set, right after the first deploy.
  - **Boundary.** The deploy has to create the functions' role. Without a cap it could give that role admin rights and run code with it. So it can only write that one role, and only with `vistaq-production-lambda-boundary` on it. `serverless.yml` adds the boundary where a stage sets `lambdaBoundary`, which staging and production do.
  - **What stays possible.** The role deploys code, and that code can read production's data. The branch policy and review are the guard for that.
  - **Shared bucket.** Serverless calls `CreateBucket` on its shared deployment bucket on every deploy and stops if that is denied, so the role allows it on that bucket name. Its files are limited to `serverless/vistaq/production/`.
  - **Staging gets the same.** `vistaq-deploy-staging` comes from the same template, so neither stage's workflow can change the other. The boundary was put on staging's existing function role by hand, because the limited role may only write to a function role that has it.
  - **Rejected: `AdministratorAccess`**, as staging's old role had. It reaches everything in the account.
  - **Rejected: `PowerUserAccess`.** It cannot create the functions' role, so the first deploy would fail, and it can still read and delete every stage's data.
- **Variable.** Each GitHub environment has its own `AWS_DEPLOY_ROLE_ARN`. There is no repository-wide one, so an environment without it cannot deploy.
- **Branch policy.** The `production` environment's deployment branches are limited to `main`, `staging` and `feature/migrate-to-serverless`. The owner releases backend and frontend together, so PR 74 is merged only at the cutover, and until then both stages deploy from this branch by manual dispatch.
  - The first deploy is `gh workflow run production.yml --ref feature/migrate-to-serverless`. A dispatch runs the copy of the file on that branch, and the file already exists on the default branch, so the dispatch is accepted.
  - Until the merge, dispatch production only from the feature branch: on `staging` and `main`, `production.yml` is still the Vercel deploy, which would release the old code to the live site.
  - The cutover change removes the feature branch from the policy.
- **Old workflow.** The backend is no longer deployed to Vercel (owner, 2026-12-30). What already runs there serves the live site until the cutover, and the old Vercel and Supabase secrets stay until then.

### D4. SES: one domain identity in Sydney, enabled per stage by a param

- **Identity.** `infra/email-identity.yml` declares an `AWS::SES::EmailIdentity` for `vistaq.co` with Easy DKIM. It is deployed once as stack `vistaq-email` in ap-southeast-2 with `aws cloudformation deploy`, and outputs the three DKIM CNAMEs for Vercel.
  - It is a separate stack because it serves every stage and lives in a different region.
- **Sending policy.** CloudFormation has no resource for an SES sending authorization policy. The policy that trusts Cognito in ap-southeast-5 is applied once with `aws sesv2 create-email-identity-policy`, and the command and policy are recorded next to the template.
  - Check the exact service principal against the Cognito docs at apply time. A staging deploy with SES switched on proves it.
- **Params.** The `SES_SOURCE_ARN` and `SES_FROM_ADDRESS` env vars become stage params:
  - `emailFrom`, for example `VistaQ <no-reply@vistaq.co>`;
  - an identity ARN in ap-southeast-2, built from `${aws:accountId}`.

  `UseSes` tests `emailFrom`. Env vars were wrong here: CI sets neither, so a CI deploy would quietly undo a setting someone made from their own machine.
- **Stages.** Staging and production set `emailFrom`. Dev stays on `COGNITO_DEFAULT`.
- **Staging waits for production access.** In the sandbox SES delivers only to verified addresses, so switching staging earlier would cut off the frontend team's sign-in codes.
- **Email authentication.**
  - The default MAIL FROM (amazonses.com) is kept. DKIM aligned with vistaq.co is enough for DMARC.
  - The existing SPF record (Firebase) is left alone.
  - A `_dmarc` record with `p=none` is recommended but optional.
- **Rejected alternatives:**
  - **SES in ap-southeast-5.** Cognito doesn't accept it for this pool.
  - **Singapore.** For a Malaysia pool, Cognito uses it only to spread `COGNITO_DEFAULT` sending.
  - **Keeping `COGNITO_DEFAULT` with a custom FROM.** It still counts against the 50-a-day account cap.

### D5. Report upload uses a client-confirmed three-step flow

The steps:
1. **Start.** `POST /api/reports/jobs` with JSON `{ reportYear, reportMonth, fileName }`.
   - It keeps the manager check and the skip-ahead guard.
   - It creates a `pending` job whose storage key is generated by the server (`<year>-<mm>/<uuid>.xlsx`). The client's file name is kept only for display.
   - It answers 201 with `{ reference, upload: { url, fields }, expiresAt, maxBytes }`, inside the usual `{ success, data }` envelope.
2. **Upload.** The browser posts the form fields and the file to `url`. The POST policy, signed with `createPresignedPost` from `@aws-sdk/s3-presigned-post`, pins:
   - the exact key;
   - the xlsx `Content-Type`;
   - `content-length-range` 1..`ReportFileMaxBytes` (10 MB by default);
   - a 15-minute expiry.
3. **Submit.** `POST /api/reports/jobs/{reference}/submit`, by the uploader only.
   - It runs `HeadObject`, and answers 409 if the file is missing. `s3:GetObject` covers the call, but S3 answers 404 for a missing key only when the role also has `s3:ListBucket` on the bucket, and 403 otherwise. So the role gains `s3:ListBucket` on the bucket ARN, and a 403 stays an error rather than "missing".
   - It moves the job from `pending` to `processing` with a condition on `pending`, so a double submit gets 409.
   - It awaits the ETL kickoff, with a 10 s `AbortSignal.timeout` on the fetch.
   - If the kickoff fails, it marks the job `failed` with the reason and answers 502.
   - Retry goes through the same head check and kickoff path. A failed job whose file the cleanup already deleted answers 409, rather than handing the ETL a dead link.

Supporting changes:
- **Status.** `pending` now means "waiting for its file and the submit". There is no new status, so the frontend's existing status enum still holds.
- **CORS.** `ReportsBucket` gains a `CorsConfiguration` that allows POST from `${param:allowedOrigins}`.
- **Cleanup.** The cleanup also queries `byStatus` for `pending` jobs older than a day. It marks them `failed` with "Upload was not submitted" on the condition that they are still `pending`, then deletes their object if there is one. Marking first keeps the file of a job submitted in between. The response adds `abandonedCount`.
- **Removed.** multer, `@types/multer` and the multipart schema are removed. `REPORT_FILE_MAX_BYTES` stays the single size setting.
- **Contract.** `openapi.yaml` describes the new contract, and `npm run gen:api` regenerates the seed client types. `sync-openapi.yml` opens the vistaq_client PR when this reaches `staging`.
- **Seed.** The demo seed is unaffected, because it uses `/reports/upload`.

Why it is built this way:
- **Rejected: kicking off the ETL from an S3 event.** The function would have no request to build the callback URL from, and would need its own Lambda.
- **Rejected: a presigned PUT.** It cannot cap the size unless the client declares the exact length in advance. The POST policy's `content-length-range` is the documented way.
- **Awaiting the kickoff.** It is the only way the kickoff runs reliably on Lambda. The 10 s timeout keeps the request well inside the 29 s API timeout.

### D6. The ETL URL and key come from SSM parameters per stage

- **How they are wired.** In `serverless.yml`, the function environment reads:
  - `ETL_SERVICE_URL: ${ssm:/vistaq/${sls:stage}/etl-service-url, ''}`;
  - `ETL_API_KEY: ${ssm:/vistaq/${sls:stage}/etl-api-key, ''}`.

  The owner creates the key as a SecureString and gives it to the ETL author. The framework resolves the parameters at deploy time, so local and CI deploys get the same values, and nothing lives in the repository or GitHub.
- **Default.** A missing parameter falls back to `''`, which keeps today's behaviour: 401 on internal routes, and a clear kickoff error.
- **Gateway.** `POST /api/reports/ingest` and `POST /api/reports/jobs/{reference}/complete` get their own routes without the Cognito authorizer, like `/api/internal/*`. Behind the catch-all route the gateway answered 401 to any ETL key before the function ran (found on staging, 2026-12-28). `internalKey` still guards both.
- **Rejected: GitHub environment secrets.** They have the same trap as the SES env vars: a local deploy would blank them.
- **Rejected for now: reading Secrets Manager at runtime.** It adds code, IAM and caching for two values.
- **Trade-off.** The key is visible in the function's configuration to anyone with `lambda:GetFunctionConfiguration`.

### D7. Dependencies are fixed without major upgrades

- **Fix.** `npm audit fix --omit=dev`, without `--force`, updates the lockfile:
  - body-parser to 2.4.x;
  - path-to-regexp to 8.4.x;
  - proxy-addr to 2.0.8;
  - qs to 6.17.x;
  - semver to 7.8.6;
  - zod to at least 4.6.6.
- **Runtime only.** `--omit=dev` keeps the fix to runtime dependencies. It also prunes dev tools from `node_modules`, so `npm ci` restores them afterwards; the lockfile keeps every dev entry. The advisories in dev tooling (lint, test and seed packages) are out of scope here.
- **multer** leaves with D5. Until then the fix moves it to 2.5.0.
- **Checks.**
  - The 400 body is `{ message, formErrors, fieldErrors }`, built from zod's `flattenError`, and no test asserts it yet. A test for that body is added before the upgrade, so the upgrade is checked against it.
  - `npm audit --omit=dev` must report 0.

### D8. Ask for 1,000 concurrent executions for the whole account

- **Request.** Quota `L-B99A9384` in ap-southeast-5, 10 → 1,000. The quota covers every stage in the account. On dev, the stream consumers alone reached 11.
- **No reserved concurrency yet.** It isn't possible at 10, and isn't needed at 1,000. If staging load ever throttles production, reserve concurrency for the production API then.

### D9. Production is loaded with reference data and an admin, then checked before the cutover

After the first deploy:
1. Run `seed:reference` with `TABLE_PREFIX=prod_vistaq_`.
2. The owner creates their own admin with `scripts/create-admin.js`, against the production pool id.
3. Run the checks:
   - `/health` on the execute-api URL;
   - `/health` through `curl --resolve` on `api.vistaq.co`;
   - a preflight from `https://app.vistaq.co` is allowed, and one from `https://stg-appv2.vistaq.co` is refused;
   - the owner signs in with an emailed code and calls `GET /auth/me`;
   - an upload is started, posted to S3 and submitted.

`seed:api` refuses production, and stays that way.

## Risks / Trade-offs

- **[The deploy role lacks a permission]** → it was rehearsed on 2026-12-29: it created, updated and ran a throwaway stage. That found one gap, `apigateway:TagResource`, which AWS's IAM action list leaves out. A later gap fails an update, which rolls back without touching data.
- **[The first create rolls back and leaves retained resources]** → follow D2's order and `sls package` first, and never `sls remove` production. If it happens anyway, delete the leftover tables and pool by hand before retrying. The stack holds no data yet.
- **[SES production access is slow or refused]** → production launches on `COGNITO_DEFAULT`, still inside the 50-a-day shared cap. The cutover waits for access. Staging stays on the default meanwhile.
- **[The SES service principal or region rules differ from the docs]** → try staging first. The update doesn't interrupt the pool, and removing `emailFrom` reverts it.
- **[Staging or dev load throttles production in the shared account]** → the quota request (D8), plus reserved concurrency if it recurs. A separate account is a non-goal.
- **[The frontend must rebuild its upload screen]** → this is why the contract changes now, before the frontend adopts the AWS backend. The new types arrive through the sync PR at the cutover merge. Before that, the frontend's branch copies `openapi.yaml` from this branch and runs its `npm run gen:types`.
- **[The ETL accepts a job after the 10 s timeout]** → the job shows `failed` while the ETL processes it. A retry may process it twice. Report ingest is last-writer-wins on (year, month), so the result is the same.
- **[No HTTP ETL exists yet]** → submit answers 502 and the job is marked failed. Reports keep flowing through the manual `/reports/ingest`, which D6 makes usable in production.
- **[The ETL key is readable in the Lambda configuration]** → only account administrators can read it. Move it to a runtime Secrets Manager read if that changes.

## Migration Plan

1. Start the long-lead items:
   - the Lambda quota request;
   - the SES identity, DKIM records and production-access request in ap-southeast-2;
   - the `api.vistaq.co` certificate and its validation record.
2. Land the code (D5 to D7) and the SES params (D4), then check them on dev.
3. Rehearse the deploy role on a throwaway stage, then set up the production role, environment and workflow (D3).
4. Dispatch a staging deploy from `feature/migrate-to-serverless`.
5. Once the frontend works against staging, dispatch the first production deploy from the same branch (D2), then load and check it (D9).
6. Once SES has production access, switch staging on, then production.

Rollback:
- Before the cutover, production serves no traffic, so a bad deploy is fixed by redeploying.
- Staging's SES switch is undone by removing `emailFrom` and redeploying.

## Open Questions

- **Supabase data.** Does the production Supabase project hold data that must move to AWS? The cutover change decides this; it doesn't change this change's tasks.
- **HTTP ETL.** Is there an HTTP ETL service, and at what URL? Until there is, `etl-service-url` stays unset in production.
- **DMARC.** Should vistaq.co publish a DMARC record (`p=none` to start)? It's optional for Cognito delivery.
