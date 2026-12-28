# Tasks

- [x] 1.1 Set the access and ID token validity to 12 hours in `serverless.yml`. Verify with the config test and, after the staging deploy, that a new sign-in returns `expiresIn` 43200. (done 2026-12-29: run 52369925033 deployed `c166444`. A test user's token, issued by the pool directly, lasts 43200 seconds. Cognito applied the new setting within a minute of the deploy.)
- [x] 1.2 Add `my_attendance` to the coaching list: the repository's batch read, the service, `openapi.yaml` and `npm run gen:api`. Verify with unit tests for agents, group leaders and the other roles, and on staging as a seed agent who joined a session. (done 2026-12-29: on staging, a seed agent's values match the attendance table, and a trainer gets null.)
- [x] 1.3 Tell the frontend session that both are on staging.
