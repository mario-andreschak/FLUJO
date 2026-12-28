/** A file of the project the check could not read, and why. */
export interface SourceLeftOut {
  path: string;
  why: 'link' | 'too-large' | 'name' | 'too-many' | 'kept-elsewhere' | 'not-delivered';
}

/** Assistive source evidence only; never installation or runtime authority. */
export interface McpSecurityReview {
  status: 'reviewed' | 'partial' | 'unsupported' | 'unavailable' | 'cancelled';
  message: string;
  source?: { repositoryUrl: string; revision: string; digest: string; fileCount: number; bytes: number };
  scanner?: { name: 'SkillSpector'; version: '2.12.0'; imageId: string; mode: 'static'; dependencyLookup: 'offline' };
  risk?: { score: number; severity: string };
  findings?: Array<{ severity: string; category: string; file: string; line?: number; message: string }>;
  /** What of the source the scanner never saw. */
  leftOut?: SourceLeftOut[];
  /** So many files were not read to the end, because the scanner's time was up. */
  outOfTime?: number;
  /** GitHub answers again at this time. */
  githubAgainAt?: number;
  limitations: string[];
}

/** Whether this machine can check the source of an app. */
export type SourceScannerState =
  | { state: 'ready' }
  | { state: 'no-docker' | 'docker-stopped' | 'no-buildx' | 'administrator-image-missing' }
  | { state: 'not-prepared'; failure?: string }
  | { state: 'preparing'; done: number; steps: number };
