# Design

## Context

- `authenticate` reads the user from the table on every request. It refuses a token issued before the last sign-out and an inactive account, whatever the token's expiry.
- The frontend signs a user out after 30 minutes without activity.
- Attendance is keyed by session and agent.

## Decisions

### D1. A 12-hour access token, and no refresh route

- **Why it is safe enough.** Sign-out and deactivation take effect on the next request, not at expiry. What grows is the time a stolen token works, from 15 minutes to at most 12 hours.
- **Rejected: a refresh route.** It would put a 30-day refresh token in the browser's storage, and add a public route and retry logic on both sides. The frontend ends idle sessions after 30 minutes anyway.

### D2. The caller's own status, read in one batch

- For agents and group leaders, the list reads the caller's attendance rows for the listed sessions with `BatchGetItem`. Other roles do not attend, so nothing is read for them and the value is null.
- **Rejected: returning the attendance records again.** The list dropped them because they grow with the audience.

## Risks / Trade-offs

- **[A shared computer keeps a session for up to 12 hours]** → the frontend's idle sign-out ends it after 30 minutes.
