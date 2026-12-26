import type { AppInstallation } from './appInstallation';
import type { MCPStdioOAuthStatus } from './mcp';
import type { AppAway } from './missingApp';

/** How one app is doing, as `GET /api/mcp/status` reports it. */
/** `running`: the browser an app drives is fetched. Everything else says why it could not be fetched yet; FLUJO tries again. */
export type BrowserFetch = 'running' | 'failed' | 'offline' | 'proxy' | 'certificate' | 'disk';

export interface AppStatus {
  status: string;
  message?: string;
  errorCode?: string;
  /** The app is on another computer, and that one is why it cannot be used. */
  away?: AppAway;
  requiresApproval?: boolean;
  /** The values it cannot start without and that nobody entered yet: its own, or ones apps share. */
  waitsFor?: string[];
  stderrOutput?: string;
  stdioOAuth?: MCPStdioOAuthStatus;
  /** The tools counted when the app last ran. */
  toolCount?: number;
  /** FLUJO is asking the running app for its tools; the next look has the number. */
  countingTools?: true;
  browserFetch?: BrowserFetch;
  /** Grows whenever the app says that its files changed. */
  resourceListVersion?: number;
  /** Its files are updated or installed, or that is not finished. */
  installation?: AppInstallation;
}

export type AppStatuses = Record<string, AppStatus>;
