export interface RestoreSelectionResult {
  /** Successfully written records or files, not merely attempted operations. */
  restored: number;
  /** Failed/skipped entries, plus markers for data omitted by a partial export. */
  failed: number;
}

export interface RestoreResponse {
  success: boolean;
  status?: 'complete' | 'partial' | 'failed' | 'empty';
  selectionResults?: Record<string, RestoreSelectionResult>;
  error?: string;
  /** `HOST_ACCESS_REQUIRED`: apps that run on the server computer were left out, because this person may not add or change them. */
  code?: string;
}
