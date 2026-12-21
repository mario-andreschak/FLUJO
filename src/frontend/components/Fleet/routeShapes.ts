import type {
  FleetCostHint,
  FleetCopyItem,
  FleetCopyResultItem,
  FleetEvent,
  FleetMachineSize,
  FleetMachineState,
  FleetProblem,
  FleetProvider,
} from '@/shared/types/fleet';

/*
 * The answers of the fleet routes built in #1883 (pairing), #1885 (cloud machines) and #1887 (copy and "use here"),
 * as this page reads them. Fields a route may leave out are optional, so an older or newer FLUJO still renders.
 */

/** `POST /api/fleet/links` (FleetLinkResult). */
export interface LinkAnswer {
  link: { machineId: string; localName?: string; card?: { name?: string } };
  /** Four words over both keys: both machines show these from now on. */
  fingerprint?: string;
  /** Four words over the other machine's key: what its invite showed. */
  inviteFingerprint?: string;
}

/** `DELETE /api/fleet/links/[machineId]` (FleetUnlinkResult): removed here either way. */
export interface UnlinkAnswer {
  /** Whether the other machine heard about it (else it learns on its next call). */
  peerTold?: boolean;
  problem?: FleetProblem;
}

/** `POST /api/fleet/machines/[machineId]/actions` (FleetMachineActionResult). */
export interface MachineActionAnswer {
  machineId?: string;
  state?: FleetMachineState;
}

export type CreationStep = 'prepare' | 'create' | 'boot' | 'link' | 'copy' | 'done';
export const CREATION_STEPS: readonly CreationStep[] = ['prepare', 'create', 'boot', 'link', 'copy', 'done'];
export type CreationState = 'running' | 'done' | 'failed' | 'cleaning-up' | 'cleaned-up';

/** A size for a new cloud machine with the provider's own type name and cost hint (FleetSizePreset). */
export interface SizePreset {
  id: string;
  size: FleetMachineSize;
  providerType?: string;
  cost?: FleetCostHint;
}

/** A cloud machine being made (FleetMachineCreationView). */
export interface CreationView {
  creationId: string;
  provider?: FleetProvider;
  name?: string;
  state: CreationState;
  step: CreationStep;
  machineId?: string;
  problem?: FleetProblem;
}

/** `GET /api/fleet/machines` (FleetMachinesInfo). */
export interface MachinesInfo {
  creations: CreationView[];
  sizes: Partial<Record<FleetProvider, SizePreset[]>>;
}

/** `POST /api/fleet/machines` answers at once (FleetCreateMachineResult). */
export interface CreateMachineAnswer {
  creationId: string;
}

/** A `machine.step` event of a creation. */
export type StepEvent = FleetEvent & { creationId?: string; step?: CreationStep };

/** `GET /api/fleet/accounts/modal-profile` (FleetModalProfileOffer). */
export interface ModalProfileOffer {
  available: boolean;
  workspace?: string;
  source?: 'environment' | 'profile';
  profile?: string;
  problem?: FleetProblem;
}

export type UseKind = 'model' | 'agent' | 'tool-server';

/** `POST /api/fleet/machines/[machineId]/use` (FleetUseResult). */
export interface UseAnswer {
  kind?: UseKind;
  localId?: string;
  name?: string;
  updated?: boolean;
}

/** One item of `POST /api/fleet/machines/[machineId]/copy` (FleetCopyResultItem with names and notes). */
export type CopyResultEntry = FleetCopyResultItem & {
  name?: string;
  neededBy?: FleetCopyItem;
  notice?: string;
  leftOut?: string[];
};
