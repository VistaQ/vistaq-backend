# Spec Delta

## Purpose

Lets a manager upload a monthly sales report file straight to storage, without the file passing through the API, and then hand it to the ETL. Covers clearing uploads that are never submitted.

## ADDED Requirements

### Requirement: Starting an upload
A manager (group leader, master trainer or admin) SHALL start a report upload by sending the report year, month and an `.xlsx` file name. The system SHALL create a `pending` job, and return the job reference with a one-time upload target. The target SHALL expire after 15 minutes and SHALL accept at most the configured size limit.

#### Scenario: Manager starts an upload
- **WHEN** a manager sends year 2026, month 5 and the file name `may.xlsx`
- **THEN** the response is 201 with the job reference, the upload URL and its form fields, the expiry time and the size limit
- **AND** the job's status is `pending`

#### Scenario: Caller is not a manager
- **WHEN** an agent starts an upload
- **THEN** the response is 403 and no job is created

#### Scenario: Skipping ahead a month
- **WHEN** the latest uploaded month of 2026 is March and a manager starts an upload for May 2026
- **THEN** the response is 409 and no job is created

#### Scenario: Not an xlsx file name
- **WHEN** the file name does not end in `.xlsx`
- **THEN** the response is 400 and no job is created

### Requirement: The file goes straight to storage
The client SHALL upload the file directly to the reports bucket with the upload target, never through the API. Storage SHALL accept an upload only at the job's own key, only with the xlsx content type, only up to the size limit and only before the target expires. Browser uploads SHALL pass CORS from the stage's allowed frontend origins.

#### Scenario: File within the limit
- **WHEN** the client posts an 8 MB xlsx file with the returned fields before the target expires
- **THEN** storage accepts the file

#### Scenario: File over the limit
- **WHEN** the client posts a file larger than the size limit
- **THEN** storage rejects the upload and stores nothing

#### Scenario: Expired target
- **WHEN** the client posts the file after the target has expired
- **THEN** storage rejects the upload

#### Scenario: Upload from the frontend
- **WHEN** the frontend at one of the stage's allowed origins posts the file from a browser
- **THEN** the browser's CORS check passes

### Requirement: Submitting hands the file to the ETL
After uploading, the user who started the upload SHALL submit the job. The system SHALL check that the file is in storage, then start the ETL with a short-lived download link and a callback URL. It SHALL respond only after the ETL accepted the job or the job was marked failed.

#### Scenario: Submit after the upload
- **WHEN** the uploader submits a `pending` job whose file is in storage, and the ETL accepts it
- **THEN** the response is 202 and the job's status is `processing`

#### Scenario: Submit before the upload
- **WHEN** the uploader submits a job whose file is not in storage
- **THEN** the response is 409 and the job stays `pending`

#### Scenario: ETL cannot take the job
- **WHEN** the ETL is not configured, cannot be reached, does not answer within 10 seconds, or refuses the job
- **THEN** the response is 502
- **AND** the job is `failed` with the reason, and can be retried

#### Scenario: Another user submits
- **WHEN** a user other than the uploader submits the job
- **THEN** the response is 403 and the job is unchanged

#### Scenario: Submitted twice
- **WHEN** the uploader submits a job that is no longer `pending`
- **THEN** the response is 409 and the job is unchanged

### Requirement: Retrying ends in a definite state
Retrying a failed job SHALL first check that its file is still in storage. The job SHALL become `processing` only when the ETL accepted it. Otherwise it SHALL stay or return to `failed` with the reason.

#### Scenario: Retry after the file was cleared
- **WHEN** a manager retries a failed job whose file is no longer in storage
- **THEN** the response is 409 and the job stays `failed`

#### Scenario: Retry while the ETL is down
- **WHEN** a manager retries a failed job and the ETL cannot take it
- **THEN** the response is 502 and the job is `failed` with the new reason

#### Scenario: Retry accepted
- **WHEN** a manager retries a failed job and the ETL accepts it
- **THEN** the response is 202 and the job is `processing`

### Requirement: Uploads never submitted are cleared
When the report-file cleanup runs, it SHALL also clear jobs that are still `pending` one day after they were created. It SHALL delete any file stored for such a job and mark the job `failed` as not submitted.

#### Scenario: Abandoned upload
- **WHEN** the cleanup runs and a job created two days ago is still `pending`
- **THEN** any file stored for it is deleted
- **AND** its status is `failed` with the reason "Upload was not submitted"

#### Scenario: Upload in progress
- **WHEN** the cleanup runs and a job created an hour ago is still `pending`
- **THEN** the job and its file are left alone
