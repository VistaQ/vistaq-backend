# Spec Delta

## ADDED Requirements

### Requirement: A sign-in lasts a working day
An access token SHALL be valid for 12 hours after sign-in, unless the user signs out or the account is deactivated first. Both SHALL take effect on the next request.

#### Scenario: Later the same day
- **WHEN** a user makes a request 8 hours after signing in
- **THEN** the request is accepted without a new code

#### Scenario: After 12 hours
- **WHEN** a user makes a request more than 12 hours after signing in
- **THEN** the request is rejected with 401

#### Scenario: Account deactivated during a session
- **WHEN** an admin deactivates a user whose token has not expired
- **THEN** the user's next request is rejected with 403
