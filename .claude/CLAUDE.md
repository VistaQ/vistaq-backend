# Project Overview
This repository is the backend API for a React/Vite frontend, on AWS. The Express app runs as one Lambda behind an API Gateway HTTP API, data lives in DynamoDB (its streams feed the award-points and stats functions), report files live in S3, and Cognito handles passwordless sign-in. Everything is defined in `serverless.yml` on Serverless Framework v4. The stack is AWS-only until the owner says otherwise; Supabase has been removed, so do not add it back.

# Workflow
- Planned work lives in OpenSpec changes under `openspec/changes/`; the current behaviour is specified in `openspec/specs/`. Finished changes are archived under `openspec/changes/archive/`.
- `/opsx:explore` to think a problem through, `/opsx:propose` to create the artifacts, `/opsx:apply` to implement tasks, `/opsx:update` to change the artifacts, `/opsx:archive` when a change is finished. When scope changes during implementation, update the proposal, design and tasks in the same step.
- `/commit-organiser` is ONLY invoked by the user. Never commit automatically.
- The DynamoDB access-pattern design is `docs/dynamodb-access-patterns.html` (gitignored, so it exists only on the owner's machine).

# AWS and Serverless
- Serverless Framework is a devDependency. Run it as `npx sls <command>`, never globally.
- `npx sls` cannot run inside Claude Code's sandbox (the framework binary and login are blocked), so give the owner the exact `! npx sls ...` command to run.
- There is no `NODE_ENV` or production/development switch: helmet always runs. CORS is configured on the HTTP API (`provider.httpApi.cors`) from the per-stage `allowedOrigins` param, not in Express; a new stage needs that param. `serverless.yml` reads no `${env:...}` values, so local and CI deploys give the same result; do not add any. `ETL_SERVICE_URL` and `ETL_API_KEY` come from the optional SSM parameters `/vistaq/<stage>/etl-service-url` and `/vistaq/<stage>/etl-api-key`, read at deploy; while the key is unset every key-authenticated internal route answers 401.
- `vercel.json` only turns off Vercel's automatic builds. Keep it until the old Vercel project is deleted: without it, a push to `staging` or `main` builds this code on Vercel, next to the old API that still serves `stg-api.vistaq.co` and `api.vistaq.co`.
- Log only through `src/utils/logger.ts`, with a correlation ID and no personal data (see `.claude/rules/logging.md`). Do not add `console.*`, Pino, Sentry or other third-party services unless told.

# Verification
- The package manager is npm. `npm run verify` runs lint and type-check.
- `npm test` runs the unit tests in `tests/` on Vitest; `npm run test:coverage` adds coverage for `src/`. Tests never read `.env`: `tests/helpers/setEnv.ts` sets fixed values and AWS calls are stubbed with `aws-sdk-client-mock`. The staging workflow runs them before deploying; the Stop hook does not, so run them yourself after changing behaviour. A fixed defect gets a regression test that fails when the fix is reverted.
- After writing `.ts` files, run `npm run verify && sh .claude/hooks/verify-stamp.sh`. The Stop hook (`.claude/hooks/stop-gate.sh`) blocks the stop until the stamp matches the working tree, and checks added comments against `.claude/rules/comments.md`.
- ESLint is deliberately minimal: JS and typescript-eslint recommended (not type-checked, `tsc` covers types) plus prettier and a few targeted rules (layering, env access, `no-console`, type-only imports, and the promise rules for `src/`). Do not add custom plugins, per-folder override blocks or a suppressions baseline.
