## About

This project was created with [express-generator-typescript](https://github.com/seanpmaxwell/express-generator-typescript).

## Getting Started

### Environment Variables

Create a `.env` file in the project root. Local runs read:

```env
PORT=3000
TABLE_PREFIX=dev_vistaq_
COGNITO_USER_POOL_ID=<UserPoolId stack output>
COGNITO_CLIENT_ID=<UserPoolClientId stack output>
```

A deploy needs nothing from `.env` or the shell. `ETL_SERVICE_URL` and `ETL_API_KEY` are optional, and a deploy reads them from two SSM parameters in the stage's region:

- `/vistaq/<stage>/etl-service-url`, a String;
- `/vistaq/<stage>/etl-api-key`, a SecureString holding a long random key that the ETL also has.

Without the URL, report jobs cannot reach the ETL. Without the key, every internal route (key-authenticated) answers 401. A new or changed parameter reaches the functions on the stage's next deploy. For a local run, set both variables in `.env` instead.

Allowed frontend origins are the per-stage `allowedOrigins` param in `serverless.yml`, and `REPORTS_BUCKET` and `STATS_QUEUE_URL` are set on the deployed functions from the stack. The local server sends no CORS headers, so a frontend on another port should use its dev-server proxy.

## Available Scripts

### `npm run clean-install`

Remove the existing `node_modules/` folder, `package-lock.json`, and reinstall all library modules.

### `npm run dev` or `npm run dev:watch` (hot reloading)

Run the server in development mode.<br/>

**IMPORTANT** development mode uses `swc` for performance reasons which DOES NOT check for typescript errors. Run `npm run type-check` to check for type errors. NOTE: you should use your IDE to prevent most type errors.

### `npm test`

Run the unit tests once with <a href="https://vitest.dev/guide/">Vitest</a>. They need no `.env`, AWS credentials or network: `tests/helpers/setEnv.ts` sets fixed test values and AWS calls are stubbed with `aws-sdk-client-mock`.

### `npm run test:watch`

Re-run the affected tests on every change.

### `npm run test:coverage`

Run the tests once and print line and branch coverage for `src/`.

### `npm run lint`

Check for linting errors.

### `npm run build`

Build the project for production.

### `npm start`

Run the production build (Must be built first).

### `npm run type-check`

Check for typescript errors.

### `npm run gen:api`

Regenerate `scripts/seed-api/api.d.ts`, the types for the demo seed's API client, from `openapi.yaml`. Run it after changing `openapi.yaml` and commit the result: a unit test fails while the committed file is out of date.

## Deploying with Serverless Framework

Serverless Framework v4 is a project devDependency, not a global install. Run every command through `npx`:

```bash
npx sls --version
npx sls package --stage dev
npx sls deploy --stage dev
npx sls remove --stage dev
```

`npm run package`, `npm run deploy` and `npm run remove` wrap the same commands; pass the stage with `npm run deploy -- --stage dev`. Resources are declared in `serverless.yml`. The first run downloads the framework binary and needs a Serverless login or license key (`SERVERLESS_ACCESS_KEY` in CI).

Pushing to `staging` deploys the staging stage through `.github/workflows/staging.yml`, after lint, type-check and the unit tests pass. The workflow's `staging` environment needs the `AWS_DEPLOY_ROLE_ARN` variable (an IAM role that trusts GitHub's OIDC provider for this repository's `staging` environment) and the `SERVERLESS_ACCESS_KEY` secret.

## Logs

Each stage keeps three logs in CloudWatch for 30 days:

- **Request log**, `/aws/http-api/vistaq-<stage>`: time, method, path, status and duration of every API call, including those the gateway refuses.
- **Stream log**, in the groups of `awardPoints`, `statsStream` and `statsRecompute`: one line for every change to a prospect or to coaching attendance, with the table, the record's id, the names of the changed fields, and the activity and points it earned.
- **Error log**, in the functions' own groups `/aws/lambda/vistaq-<stage>-<function>`: the cause of each server error, failed stream record and skipped award.

Every line about a request has its `correlationId`. The API sends the same id back in the `x-correlation-id` header, and the points and figures that follow from a request carry it too. When the gateway refuses a request, for example with a 401, the same id is in the `apigw-requestid` header instead. To find everything about one request, select all of the stage's groups in CloudWatch Logs Insights and search for it:

```
fields @timestamp, @log, @message
| filter @message like "<correlation id>"
| sort @timestamp asc
```

The `event` of a stream log line says what happened:

| `event` | Meaning |
|---|---|
| `points_awarded` | The change earned points. Deleting a prospect takes its points back, so `points` is negative. |
| `no_points_awarded` | The change earned nothing, and `reason` says why. |
| `figures_queued` | The change is waiting for the agent's figures to be recounted. |
| `figures_updated` | The agent's figures were recounted. One line can cover several changes, so it lists their ids. |

To watch the request log (a line takes up to a minute to arrive), the points, or only what went wrong with them:

```bash
aws logs tail /aws/http-api/vistaq-staging --region ap-southeast-5 --follow
aws logs tail /aws/lambda/vistaq-staging-awardPoints --region ap-southeast-5 --follow --filter-pattern '{ $.level = "*" }'
aws logs tail /aws/lambda/vistaq-staging-awardPoints --region ap-southeast-5 --follow --filter-pattern '{ $.level = "error" || $.level = "warn" }'
```

A deleted record has no `correlationId`, so search for its `recordId`. Emails, phone numbers, sign-in codes and tokens stay out of all three logs, and the stream log never shows a field's value. `.claude/rules/logging.md` has the rules for new log lines.

## Alarms

Five alarms per stage email one address when something fails. Each fires on the first failure within five minutes:

| Alarm | What happened | Where to look |
|---|---|---|
| `vistaq-<stage>-api-errors` | An API call answered with a server error (5xx) | Error log of `api`, event `request_failed` |
| `vistaq-<stage>-points-and-figures-errors` | Awarding points or recounting figures failed, and may still succeed on a retry | Error logs of `awardPoints`, `statsStream` and `statsRecompute` |
| `vistaq-<stage>-award-points-failures` | Points were not awarded after every retry | The queue with the alarm's name |
| `vistaq-<stage>-stats-stream-failures` | Figures were not queued for a recount after every retry | The queue with the alarm's name |
| `vistaq-<stage>-stats-dlq` | An agent's figures were not recounted after every retry | The queue `vistaq-<stage>-stats-dlq.fifo` |

The address is in an SSM parameter, because this repository is public. Set it before the stage's deploy:

```bash
aws ssm put-parameter --region ap-southeast-5 --type String \
  --name /vistaq/<stage>/alarm-email --value <address>
```

After the deploy, AWS sends that address a confirmation email. No alarm arrives until its link is clicked. Every alarm email also has an unsubscribe link, which stops the alarms without telling anyone. A stage without the parameter has the alarms but sends no email.

An alarm emails once, when it starts, however many errors follow. `api-errors` also fires on the two 503 answers the API gives on purpose: maintenance mode and a failed user lookup. A queue's alarm stays on until the queue is empty, so a second failure in the same queue sends no new email. Messages stay in a queue for 14 days.

## Backups

Every table has point-in-time recovery: it can be restored to any second of the last 35 days. A restore always creates a new table, so the data then has to be copied back:

```bash
aws dynamodb restore-table-to-point-in-time --region ap-southeast-5 \
  --source-table-name <table> --target-table-name <table>-restored \
  --restore-date-time <time in UTC>
```

This does not cover the Cognito accounts or the report files in S3.

## Sign-in Email (SES)

Cognito emails a code for every sign-in. A stage sends it in one of two ways, chosen by the `emailFrom` param in `serverless.yml`:

- **Not set:** Cognito's default sender. It sends at most 50 emails a day, and every stage in the AWS account shares that cap.
- **Set**, for example `emailFrom: VistaQ <no-reply@vistaq.co>`: the account's SES identity for `vistaq.co`, from that address, with the VistaQ email in `EmailAuthenticationMessage`. Cognito uses that email only while MFA is optional, so the stack sets that too. Users still sign in with the emailed code alone. Removing the param goes back to the default sender and its plain text.

The identity is in **ap-southeast-2 (Sydney)**, not in the stages' region. For a user pool in ap-southeast-5 (Malaysia), Cognito accepts only an identity in Sydney. Every stage shares it, so it is set up once per account, outside `serverless.yml`:

1. **Identity.** The `vistaq-email` stack creates it with Easy DKIM:

   ```bash
   aws cloudformation deploy --region ap-southeast-2 \
     --stack-name vistaq-email --template-file infra/email-identity.yml
   ```

2. **DKIM records.** The stack outputs `DkimRecord1` to `DkimRecord3`. Each is a CNAME in the vistaq.co DNS on Vercel. SES verifies the domain once it sees them, and they have to stay there.
3. **Sending policy.** It lets Cognito in ap-southeast-5 send through the identity, only for this account's user pools:

   ```bash
   aws sesv2 create-email-identity-policy --region ap-southeast-2 \
     --email-identity vistaq.co --policy-name cognito-ap-southeast-5 \
     --policy file://infra/ses-cognito-policy.json
   ```

4. **Sandbox exit.** SES starts in a sandbox that delivers only to verified addresses. AWS has granted this account production access in ap-southeast-2. A new account has to request it before any stage sets `emailFrom`, or its users stop getting codes.

`infra/README.md` has the commands that check the identity and policy, and how to change the policy.

## Production

The `production` stage runs the same `serverless.yml` as staging, with its own params:

- **Tables** start with `prod_vistaq_`. The tables and the reports bucket stay if the stack is deleted, and the user pool has deletion protection.
- **Frontend:** only `https://app.vistaq.co` may call the API.
- **Domain:** `api.vistaq.co`. The stack creates it, but public DNS points at the old API on Vercel until the cutover.
- **Limits:** `lambdaBoundary` caps what the functions may do. `infra/README.md` explains the deploy role and this cap.

### Deploying it

`.github/workflows/production.yml` runs lint, type-check and the unit tests, then deploys. It uses the `production` GitHub environment, which has its own `AWS_DEPLOY_ROLE_ARN`.

- **After the cutover**, a push to `main` deploys production.
- **Until the cutover**, start it by hand, and only from `feature/migrate-to-serverless`:

  ```bash
  gh workflow run production.yml --ref feature/migrate-to-serverless
  ```

  Never start it from `staging` or `main` before then. Their copy of the workflow still deploys the old code to the live site on Vercel.

Never run `npx sls remove --stage production`.

### The first deploy

The first deploy has to succeed in one attempt. If it fails, the rollback leaves the tables, reports bucket and user pool behind, and the next try stops because the tables already exist. So take it in this order:

1. Check that the certificate for `api.vistaq.co` is issued. This prints `ISSUED`:

   ```bash
   aws acm describe-certificate --region ap-southeast-5 \
     --certificate-arn <apiCertificateArn in serverless.yml> --query Certificate.Status --output text
   ```

2. Check that the `vistaq-deploy-production` stack exists and is up to date with `infra/deploy-role.yml`, and that the `/vistaq/production/etl-api-key` and `/vistaq/production/alarm-email` parameters are set.
3. Build the template with `npx sls package --stage production`. In `.serverless/cloudformation-template-update-stack.json`, check the domain, `Retain` on the tables and bucket, and `COGNITO_DEFAULT` as the email sender.
4. Leave `emailFrom` unset, so the first deploy does not depend on SES.
5. Start the workflow as above.
6. Set `HttpApiId` on the `vistaq-deploy-production` stack, with the command in `infra/README.md`. Until then, the deploy role can also change the other HTTP APIs in the region.

If the first deploy does fail, delete what is left by hand before trying again: the tables, the reports bucket, the user pool (turn off its deletion protection first) and the failed stack. Do this only while production has never held real data.

### Loading it

Use your own AWS credentials: the deploy role cannot write table data or users.

```bash
TABLE_PREFIX=prod_vistaq_ AWS_REGION=ap-southeast-5 npm run seed:reference
TABLE_PREFIX=prod_vistaq_ COGNITO_USER_POOL_ID=<UserPoolId stack output> \
  node scripts/create-admin.js <email> "<full name>"
```

The first command writes the point activity types and the default point configs. The second creates an admin, who signs in with an emailed code. The demo seed refuses production.

### Checking it before the cutover

Get the addresses from the stack:

```bash
aws cloudformation describe-stacks --region ap-southeast-5 --stack-name vistaq-production \
  --query "Stacks[0].Outputs[].[OutputKey,OutputValue]" --output table
```

1. **Health**, on the API's own address and then on `api.vistaq.co` without changing DNS. Both answer 200:

   ```bash
   curl -i <HttpApiUrl>/health
   curl -i --resolve "api.vistaq.co:443:$(dig +short <ApiDomainTarget> | head -1)" https://api.vistaq.co/health
   ```

2. **Allowed frontend.** The answer has an `access-control-allow-origin` header for `https://app.vistaq.co`, and none for `https://stg-appv2.vistaq.co`:

   ```bash
   curl -i -X OPTIONS <HttpApiUrl>/api/auth/me \
     -H 'Origin: https://app.vistaq.co' -H 'Access-Control-Request-Method: GET'
   ```

3. **Sign-in**, as the admin created above. The first call emails a code and returns a `session` for the second, which returns `data.tokens.accessToken` for the third:

   ```bash
   curl <HttpApiUrl>/api/auth/login -H 'Content-Type: application/json' \
     -d '{"email":"<email>"}'
   curl <HttpApiUrl>/api/auth/login/verify -H 'Content-Type: application/json' \
     -d '{"email":"<email>","session":"<session>","code":"<code>"}'
   curl <HttpApiUrl>/api/auth/me -H 'Authorization: Bearer <access token>'
   ```

4. **ETL key.** `POST /api/reports/ingest` with an empty body answers 401 without the key and 400 with it.
5. **Report upload.** Follow the three steps in [Report Uploads](#report-uploads). Without an ETL address, the last step answers 502 and marks the job `failed`.
6. **DNS.** `dig +short api.vistaq.co` still shows Vercel.

Then turn on SES: set `emailFrom: VistaQ <no-reply@vistaq.co>` for `production` in `serverless.yml`, deploy again, and check that the next code comes from that address. This updates the user pool without replacing it.

### Cutover checklist

The cutover is its own change, made once the frontend is approved on staging:

1. Decide whether the old production data in Supabase has to move, and move it.
2. Point the existing `api` DNS record at `ApiDomainTarget`. Change the record rather than deleting it, and keep the certificate's validation record.
3. Check that the branch's last commit has no Vercel status, so `vercel.json` still stops Vercel from building it.
4. Merge into `staging`, then `staging` into `main`, together with the frontend release.
5. Remove `feature/migrate-to-serverless` from the `production` environment's allowed branches.
6. Once the demo site no longer uses the old staging API, delete the old Vercel project, then `vercel.json`, and remove the Vercel and Supabase secrets.

## Demo Data on a Stage

`npm run seed:api -- --stage <stage>` fills a non-production stage with demo data through the deployed API, so every record passes the API's validation and the stream consumers derive points and statistics as they would for real data. The data set is the same on every run:

- a seed admin, a master trainer and 3 trainers;
- 5 `Seed …` groups with 30 agents, one leader per group, and 40 `SEED` agent codes (10 unused);
- about 300 prospects moved through appointment and sales;
- 8 events and 8 coaching sessions 1 to 8 weeks ahead, with some agents joined;
- a sales report for each finished month of the current year.

What to know before running it:

- **No `.env` needed.** It needs AWS credentials for the stage's account, and reads the API address, user pool and tables from the `vistaq-<stage>` stack. It refuses `production`, and any stack whose tables start with `prod_`.
- **Nobody can sign in as a seed user.** Seed users are `seed-<role>-NN@example.com` and get no email. The run signs them in with a temporary password and, even if it fails or is stopped with Ctrl+C, leaves each with a random password nobody knows. Look at the data with your own account.
- **One run at a time.** It refuses to start while seed data is on the stage. A run that stops part way leaves its record in `scripts/seed-api/.runs/<stage>.json` (gitignored). Remove what it created with the reset command it prints.
- **Load.** A run takes under a minute. It keeps 3 requests in flight and retries throttled ones (503), because the API and the stream consumers share the account's 10 concurrent Lambda executions.
- **Current month only.** The API stamps the server's clock on prospects, stage changes and attendance, and refuses past event and session dates. So all prospect activity lands in the current month, and monthly dashboards and the leaderboard show one month of it. Only the sales reports cover earlier months. For backdated history on dev, use `npm run seed`, which writes DynamoDB directly.

`npm run seed:api:reset -- --stage <stage>` removes everything the seed created:

- **What it removes:**
  - users from Cognito and the users table;
  - groups, agent codes, prospects, events, sessions and sales reports;
  - the points, statistics and report rows the consumers derived from them.
- **How it finds the data:** from the run record and the seed markers (`seed-…@example.com`, `Seed ` group names, `SEED` codes, `Seed: ` titles), so it still works if the record is lost.
- **Late rows:** it deletes prospects and attendance first, and keeps sweeping until two passes in a row find nothing, because deletes make the consumers write late reversal rows.
- **Real records:** a real record that only refers to seed data is listed and left alone, such as an event your team aimed at a seed group.
- **Dry run:** add `--dry-run` to list what it would delete without deleting.

`npm run seed:api:snapshot -- save --stage <stage>` saves every table and the user pool's usernames to `scripts/seed-api/.runs/<stage>.snapshot.json`. `npm run seed:api:snapshot -- diff --stage <stage>` compares the stage with that save. Save one before seeding, and diff after a reset to confirm the stage is back where it was. Snapshots hold real stage data, which is why they stay in the gitignored folder.

## Report Uploads

A monthly sales report goes straight from the browser to the reports bucket, never through the API:

1. `POST /api/reports/jobs` with `{ reportYear, reportMonth, fileName }` creates a `pending` job and returns a signed upload target (`upload.url` and `upload.fields`). The target works for 15 minutes and takes one xlsx file of up to `REPORT_FILE_MAX_BYTES` (10 MB unless set).
2. The browser posts the fields, then the file as the last field named `file`, to `upload.url`.
3. `POST /api/reports/jobs/{reference}/submit` checks the file arrived and hands it to the ETL. It answers 202 once the ETL accepts the job, or 502 after marking the job `failed`.

The bucket accepts those posts only from the stage's `allowedOrigins`. A local frontend on another port therefore has to use an origin in the dev list (`http://localhost:5173`), because the dev-server proxy does not cover this request. A job still `pending` a day after it started is marked `failed` ("Upload was not submitted") by the report-file cleanup, which also deletes its file.

## Additional Notes

- If `npm run dev` gives you issues with bcrypt on MacOS you may need to run: `npm rebuild bcrypt --build-from-source`.
