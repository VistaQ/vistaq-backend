# Proposal

## Why

Dev and staging run on AWS, but production is still the old Vercel and Supabase deployment. The AWS setup also has gaps that would break or throttle real use:
- **Email limit:** Cognito's default email sends at most 50 messages a day for the whole account, and every sign-in emails a code.
- **Upload size:** report files above about 4 MB cannot reach the Lambda.
- **Concurrency:** the account allows only 10 concurrent Lambda executions.
- **Vulnerabilities:** six runtime dependencies have known advisories.
- **ETL key:** no deployed stage can accept a sales report, because the ETL key never reaches the function.

This change gets a production stack ready to take over, so the cutover after the frontend signs off on staging is only a DNS switch and a merge.

## What Changes

- **Production stage.**
  - The only allowed origin is `https://app.vistaq.co`.
  - The API custom domain is `api.vistaq.co`, with its own ACM certificate.
  - The stack creates the domain, but DNS keeps pointing at Vercel until the cutover.
- **Production workflow.**
  - `.github/workflows/production.yml` replaces the Vercel and Supabase deploy with the staging pattern: lint, type-check, tests, an OIDC role, then `sls deploy --stage production`.
  - It runs on a push to `main`, or by manual dispatch from `main` or, until the cutover, `feature/migrate-to-serverless`.
  - The first deploy is dispatched from `feature/migrate-to-serverless`, then the stack is loaded with reference data and the owner's admin account.
- **SES for Cognito email.**
  - A `vistaq.co` domain identity with DKIM in ap-southeast-2, which is the SES region Cognito requires for a user pool in Malaysia.
  - SES leaves the sandbox there.
  - Per-stage params replace the `SES_SOURCE_ARN` and `SES_FROM_ADDRESS` env vars.
  - Staging and production send codes from `VistaQ <no-reply@vistaq.co>`. Dev keeps Cognito's default sender.
- **BREAKING: presigned report upload.**
  1. `POST /api/reports/jobs` takes JSON (year, month and file name) and returns a presigned S3 POST.
  2. The browser uploads the file straight to S3.
  3. A new `POST /api/reports/jobs/{reference}/submit` checks the file and starts the ETL.

  The multipart upload and multer are removed. The ETL kickoff now finishes, or marks the job failed, before the response. Today it is fire-and-forget, and Lambda can freeze it before it completes. Uploads that are never submitted are cleared by the report-file cleanup.
- **ETL credentials per stage.** `ETL_SERVICE_URL` and `ETL_API_KEY` come from per-stage SSM parameters resolved at deploy. Production can then accept the interim manual ingest now, and the HTTP ETL once it exists. The ingest and job-complete routes skip the gateway's Cognito check, which rejected the ETL key before the application could read it.
- **Dependencies.**
  - Fix the runtime advisories: body-parser, path-to-regexp, proxy-addr and qs (all under express), and zod. A seventh, semver under jsonwebtoken, was published before the fix landed and is fixed with them.
  - multer leaves with the upload change.
- **Lambda concurrency.** Ask AWS to raise the account's concurrency quota in ap-southeast-5 from 10 to 1,000. Dev, staging and production share it.

Left for the cutover change, after the frontend signs off:
- Pointing `api.vistaq.co` at API Gateway, merging to `main`, and releasing the frontend.
- Moving production's Supabase data, if it has any that must survive. Users would get new Cognito ids. The old API still answers at `api.vistaq.co`. This question blocks the cutover, not this change.

## Capabilities

### New Capabilities

- `report-upload`: how a manager uploads a sales report file. It covers the presigned upload straight to storage, submitting it, handing it to the ETL, and clearing uploads that were never submitted.

### Modified Capabilities

- `serverless-deployment`:
  - prerequisites created outside the stage stack: certificates and the SES identity;
  - the production stage;
  - CI deploys for staging and production;
  - per-stage ETL credentials.
- `cognito-authentication`: on staging and production, sign-in codes are sent through SES from the VistaQ address.

## Impact

- **Code:**
  - `src/routes/reportJob.routes.ts`;
  - the report job controller, service and repository;
  - `src/services/storage.service.ts` (presigned POST and a head check);
  - `src/services/etl.service.ts` (timeout);
  - `src/services/reportFileCleanup.service.ts`;
  - `openapi.yaml` and the generated `scripts/seed-api/api.d.ts`.
- **Config:**
  - `serverless.yml`: production params, SES params, CORS on the reports bucket, ETL parameters;
  - `.github/workflows/production.yml`;
  - a new CloudFormation template for the SES identity in ap-southeast-2;
  - a new CloudFormation template for a stage's deploy role and its functions' permissions boundary.
- **Dependencies:**
  - add `@aws-sdk/s3-presigned-post`;
  - remove `multer` and `@types/multer`;
  - move express's transitive dependencies and zod to fixed versions.
- **Frontend:** the upload screen moves to the three-step flow. `sync-openapi.yml` delivers the new types when this reaches `staging`.
- **Owner actions:**
  - DNS records on Vercel for the certificate and DKIM;
  - two AWS reviews: SES production access and the Lambda quota;
  - the production GitHub environment and its deploy role;
  - the ETL key parameter.
- **Seed:** unaffected. `seed:api` loads reports through the JSON `/reports/upload` route.
