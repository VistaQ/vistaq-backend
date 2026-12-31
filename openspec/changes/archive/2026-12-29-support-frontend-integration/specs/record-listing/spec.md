# Spec Delta

## MODIFIED Requirements

### Requirement: Coaching list returns attendance counts only
The system SHALL return, for each session in the coaching-session list, the number of attendance records, the number that joined and the caller's own attendance status, and SHALL NOT embed the attendance records. The status SHALL be null for a caller without a record. The session detail SHALL return the full attendance.

#### Scenario: List item
- **WHEN** a client lists coaching sessions
- **THEN** each session has `attendance_total`, `attendance_joined` and `my_attendance`, and no attendance records

#### Scenario: Own attendance
- **WHEN** an agent who joined one of two sessions lists them
- **THEN** `my_attendance` is `joined` on that session, and their pending status or null on the other

#### Scenario: Caller who does not attend
- **WHEN** an admin, master trainer or trainer lists coaching sessions
- **THEN** `my_attendance` is null on every session

#### Scenario: Detail view
- **WHEN** a client requests one session
- **THEN** the response includes every attendance record

#### Scenario: Counts stay current
- **WHEN** an agent's attendance status changes to joined
- **THEN** the session's `attendance_joined` count increases by one
