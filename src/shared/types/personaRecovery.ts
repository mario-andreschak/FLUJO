export interface PersonaRecoveryBackupSummary {
  sourceWorkspace: string;
  captureId: string;
  capturedAt: number;
  archiveBytes: number;
  counts: Record<string, number>;
  /** How many files of the agents stayed behind, because they cannot be copied. */
  leftOut: number;
}

export interface PersonaRecoveryRestorePreview {
  sourceWorkspace: string;
  destinationWorkspace: string;
  captureId: string;
  capturedAt: number;
  archiveSha256: string;
  archiveBytes: number;
  /** Only what is missing is added to a workspace that is there. */
  destinationExists: boolean;
  /** Personas that are still there, by name. They stay as they are. */
  keptPersonas: string[];
  sourceCounts: Record<string, number>;
  restoredCounts: Record<string, number>;
  changes: Record<string, number>;
  requiredModelIds: string[];
  requiredAppNames: string[];
}
