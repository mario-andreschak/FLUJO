/** What an agent may do on the person's own computer only after that person said yes. */
export type AgentCapability = 'browser' | 'screen';

/** The answers a permission question offers. Every client sends back one of these texts. */
export const PERMISSION_ANSWERS = {
  agent: 'Allow for this agent',
  everyone: 'Always allow',
  no: 'Not now',
} as const;

export type ScreenUnavailable = 'no-screen' | 'reachable-from-outside';

export interface AgentPermissionView {
  /** Every agent may do it without a question. */
  everyone: boolean;
  /** Agents that were allowed one by one. */
  agents: Array<{ id: string; name: string }>;
  setByAdministrator?: 'on' | 'off';
  unavailable?: ScreenUnavailable;
}

export type AgentPermissionsView = Record<AgentCapability, AgentPermissionView>;

export function isAgentCapability(value: unknown): value is AgentCapability {
  return value === 'browser' || value === 'screen';
}
