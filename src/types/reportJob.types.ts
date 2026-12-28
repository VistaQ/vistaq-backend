export interface ReportJobIns {
  uploaded_by: string;
  storage_path: string;
  file_name: string;
  report_year: number;
  report_month: number;
}

export type ReportJobStatus = 'pending' | 'processing' | 'completed' | 'failed';

export interface IReportJob {
  id: string;
  reference: string;
  uploaded_by: string;
  storage_path: string;
  file_name: string;
  report_year: number;
  report_month: number;
  status: ReportJobStatus;
  batch_id: string | null;
  result: unknown;
  error_message: string | null;
  attempts: number;
  created_at: string;
  updated_at: string;
}

export interface ICreateJobParams {
  uploadedBy: string;
  fileName: string;
  reportYear: number;
  reportMonth: number;
}

export interface IReportUpload {
  reference: string;
  upload: { url: string; fields: Record<string, string> };
  expiresAt: string;
  maxBytes: number;
}

export interface ISubmitJobParams {
  reference: string;
  callerId: string;
  callbackBaseUrl: string;
}

export interface ICompleteJobParams {
  reference: string;
  status: 'success' | 'failed';
  etlResult?: unknown;
  error?: string;
}

export interface IEtlKickoffParams {
  reference: string;
  fileUrl: string;
  callbackUrl: string;
}
