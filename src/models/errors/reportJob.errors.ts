/******************************************************************************
                            Report Job Domain Errors
******************************************************************************/

export class ReportJobNotFoundError extends Error {
  public constructor(message = 'Report job not found') {
    super(message);
    this.name = 'ReportJobNotFoundError';
  }
}

export class JobNotRetryableError extends Error {
  public constructor(message = 'Only failed jobs can be retried') {
    super(message);
    this.name = 'JobNotRetryableError';
  }
}

export class EtlServiceError extends Error {
  public constructor(message = 'ETL service request failed') {
    super(message);
    this.name = 'EtlServiceError';
  }
}

export class ReportJobForbiddenError extends Error {
  public constructor(
    message = 'Only the user who started the upload can submit it',
  ) {
    super(message);
    this.name = 'ReportJobForbiddenError';
  }
}

export class JobNotPendingError extends Error {
  public constructor(message = 'Only pending jobs can be submitted') {
    super(message);
    this.name = 'JobNotPendingError';
  }
}

export class ReportFileMissingError extends Error {
  public constructor(message = 'The report file is not in storage') {
    super(message);
    this.name = 'ReportFileMissingError';
  }
}

/** Thrown after the job was marked failed with the ETL's reason. */
export class EtlKickoffFailedError extends Error {
  public constructor(message = 'The ETL service did not accept the job') {
    super(message);
    this.name = 'EtlKickoffFailedError';
  }
}
