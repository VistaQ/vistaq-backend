# Tasks

## 1. Long-lead AWS and DNS requests (start first; the reviews run alongside the code work)

- [x] 1.1 Request quota `L-B99A9384` (Lambda concurrent executions) at 1,000 in ap-southeast-5. Send it only after the owner confirms the request. Verify that `aws service-quotas list-requested-service-quota-change-history-by-quota` lists it. Then, once AWS approves it, verify that `get-service-quota` returns 1000. (2026-12-23: sent with the owner's OK. Request `f3a5c7cfb07e4ff4a165705c7381bab8yaU2TlUe` is listed in the change history. Approved 2026-12-24: the request is `CASE_CLOSED` and `get-service-quota` returns 1000.)
- [x] 1.2 Add `infra/email-identity.yml`: an `AWS::SES::EmailIdentity` for `vistaq.co` with Easy DKIM, whose outputs are the three DKIM CNAMEs. Deploy it as stack `vistaq-email` in ap-southeast-2 and give the owner the CNAMEs (and an optional `_dmarc` `p=none` record) for Vercel DNS. Verify that `aws sesv2 get-email-identity --email-identity vistaq.co --region ap-southeast-2` shows `VerifiedForSendingStatus: true` and DKIM `SUCCESS`. (2026-12-23: stack `vistaq-email` is CREATE_COMPLETE. The three DKIM CNAMEs were added with `npx vercel dns add vistaq.co ... --scope vistaq` and resolve publicly. No DMARC record was added. The zone also holds an older Resend setup on `send` and `resend._domainkey`, which was left untouched. Done at 00:21 on 2026-12-24: `VerifiedForSendingStatus: true`, DKIM `SUCCESS`.)
- [x] 1.3 Apply the sending authorization policy that trusts Cognito's ap-southeast-5 service principal, checking the principal against the Cognito docs. Use `aws sesv2 create-email-identity-policy`, and record the command and policy in `infra/README.md`. Verify with `get-email-identity-policies`. (done 2026-12-23. The principal is `cognito-idp.ap-southeast-5.amazonaws.com`, as in the docs' alternate-region example. The policy is limited to this account's user pools in ap-southeast-5 and stored in `infra/ses-cognito-policy.json`. `get-email-identity-policies` lists `cognito-ap-southeast-5`.)
- [x] 1.4 Request SES production access in ap-southeast-2: transactional mail, sign-in codes for `app.vistaq.co`. Send it only after the owner confirms the wording. Verify that `aws sesv2 get-account --region ap-southeast-2` shows `ProductionAccessEnabled: true` once AWS grants it. (2026-12-24: sent with the owner's wording and numbers (about 200 users, up to 300 emails a day) once DKIM verified. Checked 2026-12-28: review `GRANTED`, `ProductionAccessEnabled: true`.)
- [x] 1.5 Request a DNS-validated ACM certificate for `api.vistaq.co` in ap-southeast-5 and give the owner the validation CNAME for Vercel. CAA already allows amazon.com. Verify that `aws acm describe-certificate` shows `ISSUED`. (2026-12-23: requested as `arn:aws:acm:ap-southeast-5:760013760993:certificate/17fe884f-c36d-4107-826e-45998b336e5e`, tagged like the staging certificate. The validation CNAME was added with the Vercel CLI and resolves publicly. The certificate was `ISSUED` at 23:33 on 2026-12-23.)

## 2. Runtime dependencies

- [x] 2.1 Before any upgrade, add a unit test for the `validate` middleware. It asserts the 400 body `{ message: 'Validation failed', formErrors, fieldErrors }` for a nested field error and for a form-level error. No test checks that body today. Verify that it passes on zod 4.3.6. (done 2026-12-24: `tests/unit/validate.middleware.test.ts`, 4 tests passing on zod 4.3.6. It covers the parsed body replacing the request body, field errors with a nested error reported under its top-level field, a form error from a cross-field rule, and a non-validation error going to `next`.)
- [x] 2.2 Run `npm audit fix` without `--force`. It moves body-parser, path-to-regexp, proxy-addr and qs (all under express), and zod, to fixed versions. Verify:
  - `npm audit --omit=dev` reports 0 vulnerabilities;
  - the 2.1 test still passes;
  - `npm run verify` and `npm test` pass.

  (done 2026-12-24 with `npm audit fix --omit=dev`, then `npm ci` to restore the dev tools it pruned from `node_modules`. Only `package-lock.json` changed:
  - body-parser 2.4.0, path-to-regexp 8.4.2, proxy-addr 2.0.8, qs 6.17.2 and zod 4.6.7;
  - semver 7.8.6, a seventh advisory (under jsonwebtoken) published since the proposal;
  - multer 2.5.0, until group 3 removes it.

  `npm audit --omit=dev` reports 0. `npm run verify` passes, and `npm test` passes all 568 tests in 50 files, including the 2.1 test.)

## 3. Presigned report upload

- [x] 3.1 Storage: add a presigned POST to `src/services/storage.service.ts` using `@aws-sdk/s3-presigned-post`. Check the current API with Context7 first. The policy must pin:
  - the exact key;
  - the xlsx content type;
  - `content-length-range` 1..`ReportFileMaxBytes`;
  - a 15-minute expiry.

  Add a head check that returns the object's size, or nothing if the object is missing. Verify with unit tests on `aws-sdk-client-mock` that cover the policy conditions and a missing object.
- [x] 3.2 Start upload: `POST /api/reports/jobs` takes JSON `{ reportYear, reportMonth, fileName }`, and `fileName` must end in `.xlsx`.
  - Keep the manager roles and the skip-ahead guard.
  - Create a `pending` job at a server-generated `<year>-<mm>/<uuid>.xlsx` key.
  - Answer 201 with `{ reference, upload: { url, fields }, expiresAt, maxBytes }`.
  - Remove `multer` and `@types/multer`.

  Verify with controller and service tests for 201, 403, 409 (no job created) and 400, and check that `multer` is gone from `package.json` and `package-lock.json`.
- [x] 3.3 Submit and retry: add `POST /api/reports/jobs/{reference}/submit`.
  - Only the uploader can submit; anyone else gets 403.
  - If the file is missing, answer 409.
  - Move the job from `pending` to `processing` with a condition on `pending`; if the job is no longer `pending`, answer 409.
  - Await the ETL kickoff, with a 10 s fetch timeout in `etl.service.ts`.
  - If the kickoff fails, mark the job `failed` with the reason and answer 502.
  - Route retry through the same head check and kickoff. A job whose file is gone answers 409 and stays `failed`, and a failed kickoff leaves the job `failed`, not `processing`.

  Verify with tests for every scenario in `specs/report-upload` "Submitting hands the file to the ETL" and "Retrying ends in a definite state". Add a regression test that fails if the kickoff runs after the response again.
- [x] 3.4 Cleanup: the report-file cleanup also takes `pending` jobs older than a day from `byStatus`. It deletes their object if there is one, and marks them `failed` with "Upload was not submitted". Verify with tests for both "Uploads never submitted are cleared" scenarios.
- [x] 3.5 Add a `CorsConfiguration` to `ReportsBucket` in `serverless.yml`: POST from `${param:allowedOrigins}`, any request header, max age 3600. Verify in the template from an owner-run `! npx sls package --stage dev`.

  (done 2026-12-28: the owner-run dev package has the CORS rule and the `s3:ListBucket` grant. The bundle has a bare `require("@aws-sdk/s3-presigned-post")` and the zip has no copy, so it comes from the runtime: AWS's `lambda/nodejs:22` image ships 3.1105.0, signs a POST with it, and starts the packaged function, which answers `/health`. What was checked:
  - the template has the CORS rule and the `s3:ListBucket` statement;
  - `@aws-sdk/s3-presigned-post` reaches the function. Serverless v4 leaves `@aws-sdk/*` external by default on nodejs18 and later, so it then has to come from the Lambda runtime. If the handler bundle has a bare `require("@aws-sdk/s3-presigned-post")` and the zip has no copy, confirm the nodejs22.x runtime ships it, or bundle it. Without it the function fails at startup and every route breaks.)
- [x] 3.6 Contract and docs:
  - Rewrite `/reports/jobs` POST in `openapi.yaml` as JSON with the 201 body.
  - Add `/reports/jobs/{reference}/submit` with 202, 403, 409 and 502.
  - Document what `pending` means and the three-step flow.
  - Run `npm run gen:api`.
  - Update the README's upload notes.

  Verify that the `api.d.ts` staleness test, `npm run verify` and `npm test` pass.
- [x] 3.7 After the owner deploys dev, check the flow on dev:
  - start an upload and post a real xlsx to S3 with `curl` and the returned fields;
  - a file over 10 MB and a post after expiry are both rejected by S3;
  - a preflight from `http://localhost:5173` to the bucket is allowed;
  - a submit before the file is posted answers 409, not 500 (checks the `s3:ListBucket` grant), and the job stays `pending`;
  - submit answers 502 on dev (no ETL), and the job is `failed` with the ETL reason;
  - a second submit answers 409.

  (done 2026-12-28 on dev: every check above passed, with a temporary master trainer that was removed afterwards. The expiry was checked in two parts instead of waiting 15 minutes: the policy the API signs expires after 15 minutes, and S3 accepted a 15-second link on the same bucket before its expiry and answered 403 "Policy expired" after it.)

## 4. ETL credentials per stage

- [x] 4.1 In `serverless.yml`, set `ETL_SERVICE_URL` and `ETL_API_KEY` on the functions from `${ssm:/vistaq/${sls:stage}/etl-service-url, ''}` and `${ssm:/vistaq/${sls:stage}/etl-api-key, ''}`. Update the env notes in `README.md` and `.claude/CLAUDE.md`. Verify:
  - an owner-run `! npx sls package --stage dev` succeeds without the parameters;
  - after the dev deploy, an internal route still answers 401.

  (done 2026-12-28; the two variables are asserted in `serverless.config.test.ts`. The dev package and deploy succeeded without the parameters, both variables are empty on `vistaq-dev-api`, and `POST /api/internal/cleanup-old-report-files` answers 401.)
- [ ] 4.2 The owner creates `/vistaq/production/etl-api-key` as a long random SecureString, without printing it here, and gives it to the ETL author. Verify after the production deploy (7.2):
  - the function's `ETL_API_KEY` is set, checked with a JMESPath `length()` so the value is never printed;
  - `POST /api/reports/ingest` without the key answers 401;
  - the same call with the key and an empty body, made by the owner, answers 400 and not 401.
- [x] 4.3 Let the ETL key reach the application: in `serverless.yml`, add `POST /api/reports/ingest` and `POST /api/reports/jobs/{reference}/complete` as routes without the Cognito authorizer. Verify:
  - the unauthenticated-route list in `serverless.config.test.ts` has both;
  - after the dev deploy, a call to each without a key answers 401 from the application (it has a `content-security-policy` header) and not from the gateway (`www-authenticate`).

  (done 2026-12-28; on dev, both routes answer a call without a key with the application's 401.)

## 5. SES email for Cognito

- [x] 5.1 Replace `${env:SES_SOURCE_ARN}` and `${env:SES_FROM_ADDRESS}` in `serverless.yml` with:
  - an `emailFrom` stage param;
  - the ap-southeast-2 identity ARN built from `${aws:accountId}`.

  `UseSes` tests `emailFrom`. Leave `emailFrom` unset on every stage for now. Verify with owner-run `sls package` for dev and staging that both still use `COGNITO_DEFAULT`. Then set `emailFrom` temporarily, re-run the package, and check that the template shows `DEVELOPER` with the Sydney `SourceArn`.

  (done 2026-12-28; the condition, sender and identity ARN are asserted in `serverless.config.test.ts`, and so is that `serverless.yml` reads no `${env:...}` value. The owner-run dev and staging packages both use `COGNITO_DEFAULT`. With a temporary `emailFrom`, since removed, the dev package shows `DEVELOPER`, that sender and the Sydney `SourceArn`.)
- [x] 5.2 Once 1.2–1.4 are done, set staging's `emailFrom: VistaQ <no-reply@vistaq.co>` and deploy staging through its workflow. Verify:
  - `describe-user-pool` shows `DEVELOPER`;
  - the owner receives a staging sign-in code from `no-reply@vistaq.co` that passes DKIM.

  (done 2026-12-29: run 52365275268 deployed `dcded60` to staging. `describe-user-pool` shows `DEVELOPER` with that sender. The owner received a staging sign-in code from `VistaQ <no-reply@vistaq.co>`, and the email shows `DKIM: PASS` for `vistaq.co`. CloudTrail shows no completed code sign-in on staging: the web app has no code screen yet.)
- [x] 5.3 Document the SES setup in the README:
  - the `vistaq-email` stack;
  - the sending policy;
  - the DKIM records;
  - the sandbox exit;
  - why the region is Sydney;
  - the 50-a-day default cap.

  Verify that the README commands match `infra/README.md`. (done 2026-12-28: README section "Sign-in Email (SES)"; both commands are identical to the ones in `infra/README.md`.)

## 6. Production workflow

- [x] 6.1 Create the deploy role `vistaq-deploy-production` and the boundary `vistaq-production-lambda-boundary` from `infra/deploy-role.yml`, after the owner confirms. The role trusts the GitHub OIDC provider for `repo:VistaQ/vistaq-backend:environment:production`, and is limited to production's own resources (D3). The commands are in `infra/README.md`. Verify, in this order:
  - owner-run `sls package` for dev and production: only production's function role has the boundary;
  - the rehearsal: a throwaway `rehearsal` stage deploys from nothing with its own copy of the role, then updates with `emailFrom` set;
  - on that stage, the API creates a user and starts a report upload, so the boundary does not block the functions;
  - the rehearsal stage, its role stack and its params block are removed;
  - after production's stack is created, `aws iam get-role` shows a trust policy with only the GitHub principal.

  (written 2026-12-28: the template, the `lambdaBoundary` param and the unit tests. The package check passed: production's function role has the boundary and dev's has none, and the policy covers all 67 resources in the production package. That was checked offline, with cfn-lint and a simulation of the calls a deploy makes. The other checks:
  - rehearsal, 2026-12-29: the first try failed on `apigateway:TagResource`, now in the template. The second created the whole `rehearsal` stage with only the limited role, `stg-api.vistaq.co` as its API domain included, and the third switched it to SES;
  - on that stage, the demo seed, every user action and the upload flow passed through the API, with no refused call in the function logs and empty failure queues;
  - with real calls, the role could not remove or swap the boundary, attach another policy, read rows or users, or read staging. With `HttpApiId` set, it could not reach dev's API;
  - the stage, its role stack and the params block are removed. `AWSServiceRoleForAmazonCognitoIdpEmailService` stays, because 5.2 and 7.5 need it.

  Done 2026-12-29: stacks `vistaq-deploy-production` and, on the owner's decision, `vistaq-deploy-staging` are `CREATE_COMPLETE`. Each role trusts only its own GitHub environment. AWS's policy simulator allows each role on its own stage and refuses it on the other. The boundary is on staging's function role, and `stg-apiv2.vistaq.co` kept reading data with it.)
- [x] 6.2 Set up the GitHub environments, after the owner confirms:
  - set `AWS_DEPLOY_ROLE_ARN` on `production` to `vistaq-deploy-production`, and on `staging` to `vistaq-deploy-staging`;
  - limit `production`'s deployment branches to `main`, `staging` and, until the cutover, `feature/migrate-to-serverless`;
  - leave the Vercel and Supabase secrets in place. `SERVERLESS_ACCESS_KEY` needs nothing: it is already a repository secret.

  Verify with `gh api repos/VistaQ/vistaq-backend/environments/production`. (done 2026-12-29: both variables and the two branch policies read back as set.)
- [x] 6.3 Rewrite `.github/workflows/production.yml` on the `staging.yml` pattern:
  - runs on a push to `main` and on `workflow_dispatch`;
  - concurrency group `deploy-production` that never cancels;
  - verify, test, OIDC credentials, then `npx sls deploy --stage production`.

  Verify that it differs from `staging.yml` only in the trigger branch, the concurrency group, the environment and the stage. (done 2026-12-28: `diff` shows those four lines and the workflow name.)

- [x] 6.4 Finish moving staging to `vistaq-deploy-staging`: after the next staging deploy, check that it succeeded with the new role (CloudTrail) and that `/health` answers 200. Then, after the owner confirms, delete the old `vistaq-backend-deploy-staging` role and the repository-wide `AWS_DEPLOY_ROLE_ARN` variable. The old role still trusts the `staging` environment and has `AdministratorAccess`, so a staging workflow can reach production until it is gone. To go back before that, remove the `staging` environment's variable.

  (2026-12-29: run 52363684548 deployed `ce60b3f` to staging. CloudTrail shows the stack update by `vistaq-deploy-staging`. `/health`, the public groups, the upload flow and the 401s from the application all pass on `stg-apiv2.vistaq.co`. The old role and the repository-wide variable are deleted, and both environments still have their own variable.)

## 7. Production stack

- [x] 7.1 Add the production params:
  - `allowedOrigins: [https://app.vistaq.co]`;
  - `apiDomainName: api.vistaq.co`;
  - `apiCertificateArn` from 1.5 (once it is `ISSUED`);
  - no `emailFrom` yet.

  Verify with an owner-run `! npx sls package --stage production` that the template has the domain and mapping, `Retain` tables and bucket, a deletion-protected pool and `COGNITO_DEFAULT`.

  (done 2026-12-28, after `describe-certificate` showed the 1.5 certificate `ISSUED` for `api.vistaq.co`; the params are asserted in `serverless.config.test.ts`. The owner-run production package has the domain and mapping, `Retain` on the tables and bucket, a deletion-protected pool and `COGNITO_DEFAULT`.)
- [ ] 7.2 Once the frontend has moved to the new API and works against staging, and after the owner confirms, dispatch the first production deploy with `gh workflow run production.yml --ref feature/migrate-to-serverless`. Verify that the run succeeds and `vistaq-production` is `CREATE_COMPLETE`. Then set `HttpApiId` on the `vistaq-deploy-production` stack, as `infra/README.md` describes.
- [ ] 7.3 Load production:
  - run `TABLE_PREFIX=prod_vistaq_ AWS_REGION=ap-southeast-5 npm run seed:reference`;
  - the owner runs `! TABLE_PREFIX=prod_vistaq_ COGNITO_USER_POOL_ID=<prod pool> node scripts/create-admin.js <email> "<name>"`.

  Verify that the point activity types and point configs exist in the `prod_vistaq_` tables.
- [ ] 7.4 Check production before the cutover:
  - `/health` on the execute-api URL;
  - `curl --resolve api.vistaq.co:443:<regional domain IP> https://api.vistaq.co/health` answers 200 with a valid certificate;
  - a preflight from `https://app.vistaq.co` is allowed, and one from `https://stg-appv2.vistaq.co` is refused;
  - the owner signs in with an emailed code and `GET /auth/me` returns their admin;
  - an upload is started, posted to S3 and submitted;
  - public DNS for `api.vistaq.co` still points at Vercel.
- [ ] 7.5 Once 5.2 has passed, set production's `emailFrom: VistaQ <no-reply@vistaq.co>` and redeploy production by dispatch from `feature/migrate-to-serverless`. Verify:
  - the stack update finishes without replacing the user pool;
  - the owner's production sign-in code comes from `no-reply@vistaq.co`.
- [ ] 7.6 Add a "Production" section to the README:
  - the stage params;
  - the first-deploy order and why it must not roll back;
  - the dispatch rule;
  - loading and checking the stack;
  - the cutover checklist, which is left to the next change.

  Verify that every command in it is the one used in 7.1–7.5.

  (written 2026-12-29, and left open until 7.2–7.5 have run its commands on production. The health, `--resolve`, preflight and stack output commands were tried against staging.)

## 8. Logs

- [x] 8.1 Add the request log, the error log and the correlation id:
  - `serverless.yml`: the gateway's request log, and 30 days for every log;
  - `src/utils/logger.ts` and `src/utils/correlation.ts`, used by the central error handler and the stream and queue handlers;
  - `infra/deploy-role.yml`: the actions AWS needs to send the request log;
  - the README's "Logs" section and `.claude/rules/logging.md`.

  Verify with unit tests that one id goes from the request to its points and figures, and that no email, phone number, sign-in code or token is logged.
- [x] 8.2 After the owner confirms, update the `vistaq-deploy-staging` stack from the template, then deploy staging. Verify:
  - a request shows up in `/aws/http-api/vistaq-staging` with its status and duration, and without its query string;
  - the `x-correlation-id` of a request is in its line;
  - all four function log groups and the request log keep 30 days.

  (done 2026-12-30: 16 of 16 test calls were logged, 16 to 49 seconds after they were made. No server error happened, so the error log has not been seen on staging yet.)
- [ ] 8.3 Update the `vistaq-deploy-production` stack from the template before the first production deploy (7.2).
- [x] 8.4 Log one line for each prospect and attendance change in the points and figures functions, with the names of the changed fields and the points earned. Verify:
  - with unit tests, that no value of a field is logged;
  - after the next staging deploy, that a temporary prospect's lines share the correlation id of its request.

  (done 2026-12-30 with a prospect that was created, changed, renamed and deleted: each request's id was in its points line and both figures lines, the delete was found by its record id, and none of the prospect's values was in any line.)

## 9. Backups and alarms

- [x] 9.1 Add point-in-time recovery to every table, and alarms that email the owner:
  - `serverless.yml`: the backups, the topic with its email address from SSM, and alarms for server errors, failed points or figures, and messages in the three failure queues;
  - `infra/deploy-role.yml`: the actions these need, limited to the stage;
  - the README's "Alarms" and "Backups" sections, and `.claude/rules/logging.md`.

  Verify with unit tests that every table, every failure queue and every function behind a stream or queue is covered, and that no email address is in the repository.
- [x] 9.2 After the owner confirms, in this order: the owner sets `/vistaq/staging/alarm-email`, the `vistaq-deploy-staging` stack is updated from the template, staging is deployed, and the owner clicks AWS's confirmation email. Verify:
  - every `stg_vistaq_` table reports point-in-time recovery as enabled;
  - a test message in a failure queue sends an alarm email, and the alarm clears once the message is removed.

  (done 2026-12-30 with `44716f9`, run 52711106918: backups are on for all 25 tables, for 35 days each. A test message in `vistaq-staging-stats-dlq.fifo` set off only its own alarm after 2 minutes, the owner received the email, and the alarm cleared 6 minutes after the message was removed. The other four alarms have not been set off.)
- [ ] 9.3 Before the first production deploy (7.2), rehearse the deploy role on the throwaway stage, as `infra/README.md` describes: only that creates tables with backups, alarms and the topic from nothing with the limited role. Then set `/vistaq/production/alarm-email`. The role update is part of 8.3. After the deploy, confirm the email and check the same two points.

## Workflow follow-up

- Archive the change once every task is done and the specs are synced.
- Seminar points, postponed by the owner on 2026-12-29: attending a seminar earns nothing. The app and API save the session type as `seminar`, but `COACHING_TYPE_ACTIVITY` in `src/services/awardPoints.service.ts` looks for `seminar_attended`. To fix it:
  - decide what a seminar is worth per hour. The configs have two unused values, `coaching_2_full_days_attended` (20) and `coaching_2_hours_online_attended` (10);
  - use one activity name in the points rule, `scripts/seed-reference-data.js` and the frontend's Rewards page, which already expects `coaching_seminar_attended`;
  - decide whether seminars attended before the fix get points. The fix alone only covers later ones.
- Coaching no-shows, planned by the owner on 2026-12-30 as its own change, not started: make marking them event-driven, so the frontend no longer calls the API for it. Today the Coaching page calls `POST /coaching-sessions/{sessionId}/mark-non-attendees` for every ended session with a no-show, each time it opens. The change replaces the idea of a pending count in the session list. To plan it:
  - the end of a session changes no record, so a DynamoDB stream alone cannot trigger it. It needs a timer, such as one EventBridge Scheduler schedule per session at its end time (the service works in ap-southeast-5), that runs the existing `markPendingAsDidNotAttend`;
  - move the timer when a session's end time changes, and remove it when the session is cancelled or deleted. Agents added after the end need marking too;
  - joining after the end stays allowed, and still earns points (owner, 2026-12-30), because some agents attend through an external party or together with another agent. An agent already marked as a no-show must still be able to join;
  - mark the sessions that ended before the change once;
  - give the marking its own correlation id, because no API request is behind it;
  - the deploy role and the functions' permissions boundary need rights for the timers;
  - afterwards, remove the marking from the frontend's `pages/Coaching.tsx`, then the API route. Until then both must stay, or no-shows remain pending.
- Sign-in code email, wanted by the owner on 2026-12-30: a proper VistaQ template instead of one plain line. The owner approved the wording, in English only. The template is in `serverless.yml`, and works only with MFA set to optional: with MFA off, Cognito ignores it. Tested on dev on 2026-12-30: the email had the design, the code alone signed in, and a deploy makes the setting by itself.
  - live on staging since 2026-12-30 (`cf8249d`, run 52691406357): the pool reports optional MFA and the approved email, and an emailed code alone signed in;
  - the owner checked the email on a phone and in Outlook, and it looks right (2026-12-30). Nothing is left to do here.
- Passkeys, chosen by the owner on 2026-12-30 instead of MFA, not started, as their own change: users choose between the emailed code and a passkey (the fingerprint, face or PIN of their device). A separate MFA step is not offered next to them: in Cognito, a user who sets one up can no longer sign in with an emailed code. The optional MFA in `serverless.yml` is only there for the sign-in email. To plan it:
  - Cognito supports it on the current plan, next to emailed codes. A user registers a passkey after signing in once with a code, and still types their email address first. The code stays as the way back in after losing a device;
  - fix the relying party ID (the domain a passkey belongs to) before the first user registers. `vistaq.co` covers its subdomains, staging and production included. Changing it later makes every passkey useless;
  - the API needs routes to register, list and remove passkeys and to sign in with one. The frontend needs the browser prompts, and a place in the profile to manage them.
- Cutover change, after the frontend signs off on `stg-appv2.vistaq.co` against `stg-apiv2.vistaq.co`:
  - decide on and run the Supabase data migration;
  - point `api.vistaq.co` at the regional domain on Vercel;
  - let the merge remove the old staging workflow: the backend is no longer deployed to Vercel (owner, 2026-12-30). `demo-app` keeps using what already runs behind `stg-api.vistaq.co`;
  - check that the branch's last commit has no Vercel status, so that `vercel.json` still stops the automatic builds;
  - merge PR 74 into `staging`, then `staging` into `main`, together with the frontend release. The first merge also opens the frontend's API types PR;
  - release the frontend;
  - drop `feature/migrate-to-serverless` from the production branch policy;
  - once the old Vercel project is deleted, delete `vercel.json`, which only keeps Vercel from building this repository;
  - remove the Vercel and Supabase secrets.
- Staging moves back to `stg-api.vistaq.co` and `stg-app.vistaq.co` only when the owner gives the go. Until then those names serve the old Vercel backend and client, which `demo-app.vistaq.co` also uses.
  - Before the switch, decide where `demo-app` goes. It reads the `demo-app` tenant from the staging Supabase data through `stg-api`.
  - Check the `stg-api` certificate (`7c4c102e…`) is still `ISSUED`. Once the stack stops using it, ACM does not renew it, and it expires 2027-05-31. A new request for the same name reuses the `_1866….stg-api` validation record, so keep that record.
  - In the staging params, set `apiDomainName: stg-api.vistaq.co` with that certificate, and add `https://stg-app.vistaq.co` to `allowedOrigins`. Deploy through `staging.yml`, then read the new `ApiDomainTarget`. The `stg-apiv2` custom domain goes away in that deploy, so staging is down until DNS moves.
  - `npx vercel alias rm stg-api.vistaq.co --scope vistaq`, then replace the `stg-api` CNAME with the new target. Remove and add in one command, never leaving `stg-api` without its own record.
  - Point the client's staging build at `https://stg-api.vistaq.co` and alias it to `stg-app.vistaq.co`.
  - Remove `stg-appv2` from `allowedOrigins`, the `stg-apiv2` CNAME and validation record, the `stg-appv2` alias, and the `stg-apiv2` certificate (`40c8c606…`).
  - In `vistaq_client`, remove `deploy-staging-v2.yml`, the `staging-v2` environment, the `BACKEND_URL` scoped to `feature/serverless-migrate`, and the `stg-appv2.vistaq.co` project domain bound to that branch.
