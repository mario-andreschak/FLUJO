/**
 * Fixed collection names beneath the selected workspace's db directory.
 * Keeping these names centralized makes backup, migrations and deletion
 * previews auditable and avoids accepting a caller-controlled path segment.
 */
export const ENDURING_AGENT_COLLECTIONS = Object.freeze({
  roleDefinitions: 'role-definitions',
  roleVersions: 'role-versions',
  personas: 'personas',
  personaCreationDrafts: 'persona-creation-drafts',
  behaviorBindings: 'persona-behaviors',
  behaviorRevisions: 'behavior-revisions',
  behaviorProposals: 'persona-behavior-proposals',
  behaviorMaintenanceRuns: 'persona-behavior-maintenance-runs',
  /** Baseline/observed outcome measurements for activated Behavior proposals. */
  behaviorOutcomeMetrics: 'persona-behavior-outcome-metrics',
  appGrants: 'persona-app-grants',
  activities: 'persona-activities',
  workItems: 'persona-work-items',
  memoryItems: 'persona-memories',
  mailboxItems: 'persona-mailbox',
  /** Private, strict-versioned Flow inputs referenced by Persona mailbox items. */
  flowDispatches: 'persona-flow-dispatches',
  /** Private transactional outbox for explicit runtime-recovery observations. */
  runtimeRecoveryReceipts: 'persona-runtime-recovery-receipts',
  leaseHistory: 'persona-lease-history',
  leases: 'persona-leases',
  deletionTombstones: 'persona-deletion-tombstones',
} as const);

export type EnduringAgentCollection =
  (typeof ENDURING_AGENT_COLLECTIONS)[keyof typeof ENDURING_AGENT_COLLECTIONS];

/** Which Roles are deleted. Kept beside them, so an earlier FLUJO can still read them and shows them as archived. */
export const DELETED_ROLES_COLLECTION = 'deleted-roles';

/** Which FLUJO works under a lease. Kept beside it, so an earlier FLUJO can still read the lease. No backup of an agent needs it. */
export const LEASE_HOLDERS_COLLECTION = 'persona-lease-holders';
