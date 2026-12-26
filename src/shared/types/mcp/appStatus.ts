import type { AppInstallation } from './appInstallation';
import type { MCPStdioOAuthStatus } from './mcp';

/** How one app is doing, as `GET /api/mcp/status` reports it. */
export interface AppStatus {
  status: string;
  message?: string;
  errorCode?: string;
  requiresApproval?: boolean;
  stderrOutput?: string;
  stdioOAuth?: MCPStdioOAuthStatus;
  /** The tools counted when the app last ran. */
  toolCount?: number;
  /** FLUJO is asking the running app for its tools; the next look has the number. */
  countingTools?: true;
  /** The browser that the app drives is fetched, or could not be fetched yet and is tried again. */
  browserFetch?: 'running' | 'failed';
  /** Grows whenever the app says that its files changed. */
  resourceListVersion?: number;
  /** Its files are updated or installed, or that is not finished. */
  installation?: AppInstallation;
}

export type AppStatuses = Record<string, AppStatus>;
