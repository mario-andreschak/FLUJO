export interface PersonaRecoveryBackupSummary {
  sourceWorkspace: string;
  captureId: string;
  capturedAt: number;
  archiveBytes: number;
  counts: Record<string, number>;
  /** Files in the folders of the agents that the backup does not hold; the first of them by name. */
  leftOut: { count: number; names: string[] };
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
// The local Next.js proxy buffers at most 100 MiB (next.config.mjs). A backup
// larger than this could be downloaded but could not be uploaded intact.
export const PERSONA_RECOVERY_MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;
