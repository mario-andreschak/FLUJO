import type { AppInstallation } from './appInstallation';
import type { AppForPeople } from './appUse';
import type { MCPStdioOAuthStatus } from './mcp';

/** How one app is doing, as `GET /api/mcp/status` reports it. */
export interface AppStatus {
  status: string;
  message?: string;
  errorCode?: string;
  requiresApproval?: boolean;
  /** The values it cannot start without and that nobody entered yet: its own, or ones apps share. */
  waitsFor?: string[];
  stderrOutput?: string;
  stdioOAuth?: MCPStdioOAuthStatus;
  /** The tools counted when the app last ran. */
  toolCount?: number;
  /** FLUJO is asking the running app for its tools; the next look has the number. */
  countingTools?: true;
  /** Grows whenever the app says that its files changed. */
  resourceListVersion?: number;
  /** Its files are updated or installed, or that is not finished. */
  installation?: AppInstallation;
  /** Set while several people use this FLUJO and the app is one they are told something about. */
  people?: AppForPeople;
}

export type AppStatuses = Record<string, AppStatus>;
