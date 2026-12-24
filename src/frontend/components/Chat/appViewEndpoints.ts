/** The answer of an app view that failed because of its address; AppFrameError turns it into words and the way to Settings. */
export const APP_VIEW_ADDRESS_PROBLEM = 'app-view-address';

export interface SandboxEndpointResponse {
  port?: number;
  token?: string;
  url?: string;
  originKey?: string;
  shared?: boolean;
  /** Server reports the `network.allowAllMcpAppContent` escape hatch. */
  allowAll?: boolean;
}

/** Per-workspace verified-resource cache of the authenticated sandbox endpoint. Cleared when the address changes. */
export const sandboxEndpointCache = new Map<string, Promise<SandboxEndpointResponse>>();
