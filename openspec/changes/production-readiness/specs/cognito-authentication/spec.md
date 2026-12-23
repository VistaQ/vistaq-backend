# Spec Delta

## ADDED Requirements

### Requirement: Sign-in code email delivery
On a stage that has an email sender configured, the sign-in code email SHALL be sent through the account's SES identity, from that sender. A stage without one SHALL use Cognito's default sender. Staging and production SHALL have a sender configured, so their sign-ins do not count against Cognito's default limit of 50 emails a day for the whole account.

#### Scenario: Production sign-in code
- **WHEN** a user requests a sign-in code on production
- **THEN** the email comes from `VistaQ <no-reply@vistaq.co>` and passes DKIM for `vistaq.co`

#### Scenario: Busy day
- **WHEN** production has already sent 50 sign-in emails today and another user requests a code
- **THEN** that code is still delivered

#### Scenario: Stage without a sender
- **WHEN** a user requests a sign-in code on dev
- **THEN** the email comes from Cognito's default sender
