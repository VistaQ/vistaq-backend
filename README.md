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

## Sign-in Email (SES)

Cognito emails a code for every sign-in. A stage sends it in one of two ways, chosen by the `emailFrom` param in `serverless.yml`:

- **Not set:** Cognito's default sender. It sends at most 50 emails a day, and every stage in the AWS account shares that cap.
- **Set**, for example `emailFrom: VistaQ <no-reply@vistaq.co>`: the account's SES identity for `vistaq.co`, from that address. Removing the param goes back to the default sender.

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
