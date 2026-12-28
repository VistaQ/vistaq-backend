# Tasks

- [ ] 1.1 Set the access and ID token validity to 12 hours in `serverless.yml`. Verify with the config test and, after the staging deploy, that a new sign-in returns `expiresIn` 43200.
- [ ] 1.2 Add `my_attendance` to the coaching list: the repository's batch read, the service, `openapi.yaml` and `npm run gen:api`. Verify with unit tests for agents, group leaders and the other roles, and on staging as a seed agent who joined a session.
- [ ] 1.3 Tell the frontend session that both are on staging.
