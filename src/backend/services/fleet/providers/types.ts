import type {
  FleetCostHint, FleetMachineSize, FleetMachineState, FleetMachineStorage, FleetPowerMode, FleetProblem, FleetProvider, FleetProviderMachineRef,
  FleetSizePreset,
} from '@/shared/types/fleet';

/**
 * One interface for every cloud (and local Docker) provider Fleet can make FLUJOs on (docs/features/fleet.md,
 * "Cloud machines"). Adapters never store anything themselves: `machines.ts` keeps the journal and the links, and
 * passes everything an adapter needs in each call.
 */

/** A linked provider account with its secrets opened, for one call. */
export interface ProviderAccount {
  accountId: string;
  provider: FleetProvider;
  /** Modal: `{tokenId, tokenSecret}`; RunPod: `{apiKey}`; Fly: `{token, org?}`; Docker: `{}`. */
  secret: Record<string, string>;
}

export interface ProviderCheckResult {
  /** Who the provider says the key belongs to (email, workspace, organization). */
  identity?: string;
  balanceUsd?: number;
  /** A warning that does not stop the account from being used (a low balance). */
  problem?: FleetProblem;
}

/** What a machine runs with: the official image and its environment. Secrets go where the provider hides them. */
export interface ProviderRuntime {
  image: string;
  /** Plain environment (`FLUJO_FLEET_KIND`, `FLUJO_DATA_DIR`, …). Visible in the provider's console. */
  env: Record<string, string>;
  /** `FLUJO_FLEET_SEAL_SECRET` and the like: kept in the provider's secret store where it has one. */
  secrets: Record<string, string>;
}

export interface ProviderCreateSpec extends ProviderRuntime {
  /** Short, stable, lower-case key of this machine: provider-side names are made from it. */
  machineKey: string;
  /** The name the person gave the machine. */
  name: string;
  size: FleetMachineSize;
  region?: string;
  power: FleetPowerMode;
  idleMinutes: number;
  /** Where the data lives while the machine sleeps, when the person chose; providers without a choice ignore it. */
  storage?: FleetMachineStorage;
}

/** Called by an adapter around every provider call that changes something, so a restart never repeats one blindly. */
export interface ProviderJournal {
  /** Before the call. `key` names the call (`create-pod`); the journal remembers it as "outcome unknown" until `after`. */
  before(key: string): Promise<void>;
  /** After the call succeeded; `resources` are provider-side names that must be cleaned up later. */
  after(key: string, resources?: Record<string, string>): Promise<void>;
  /** Plain-language progress for the page ("Downloading the FLUJO image"). */
  progress?(text: string): void;
}

export interface ProviderCallOptions {
  signal?: AbortSignal;
  journal?: ProviderJournal;
}

export interface ProviderMachine {
  ref: FleetProviderMachineRef;
  /** The https (or loopback http) origin where the machine answers. */
  address: string;
}

export interface ProviderStatus {
  state: FleetMachineState;
  address?: string;
  cost?: FleetCostHint;
  /** The provider's own words about the state, when it gave any. */
  detail?: string;
}

/** After wake, restart or resize: what changed. Modal and RunPod resizes give a new machine id and address. */
export interface ProviderChange {
  ref: FleetProviderMachineRef;
  address: string;
}

export interface FleetProviderAdapter {
  readonly provider: FleetProvider;
  /** Checks the key with the provider. Throws FleetError with the provider's words when it is refused. */
  check(account: ProviderAccount, options?: ProviderCallOptions): Promise<ProviderCheckResult>;
  /** Small, medium and large, with the provider's machine types and costs. */
  sizes(): FleetSizePreset[];
  create(account: ProviderAccount, spec: ProviderCreateSpec, options?: ProviderCallOptions): Promise<ProviderMachine>;
  status(account: ProviderAccount, ref: FleetProviderMachineRef, options?: ProviderCallOptions): Promise<ProviderStatus>;
  wake(account: ProviderAccount, ref: FleetProviderMachineRef, runtime: ProviderRuntime, options?: ProviderCallOptions): Promise<ProviderChange>;
  sleep(account: ProviderAccount, ref: FleetProviderMachineRef, options?: ProviderCallOptions): Promise<void>;
  restart(account: ProviderAccount, ref: FleetProviderMachineRef, runtime: ProviderRuntime, options?: ProviderCallOptions): Promise<ProviderChange>;
  resize(account: ProviderAccount, ref: FleetProviderMachineRef, size: FleetMachineSize, runtime: ProviderRuntime, options?: ProviderCallOptions): Promise<ProviderChange>;
  /**
   * Starts the machine again on `runtime.image` (another FLUJO version), keeping its data; the answer's ref names that
   * image. Absent where the provider cannot change a machine's image (the update is then refused with the way out).
   */
  update?(account: ProviderAccount, ref: FleetProviderMachineRef, runtime: ProviderRuntime, options?: ProviderCallOptions): Promise<ProviderChange>;
  /** Removes everything Fleet made for the machine. Parts that are already gone count as removed. */
  remove(account: ProviderAccount, ref: FleetProviderMachineRef, options?: ProviderCallOptions): Promise<void>;
  /** The machine's last output lines. */
  logs(account: ProviderAccount, ref: FleetProviderMachineRef, lines?: number, options?: ProviderCallOptions): Promise<string[]>;
  costHint(spec: { size: FleetMachineSize; power: FleetPowerMode; storage?: FleetMachineStorage }): FleetCostHint;
  /** How long a new machine may take to answer, so the wait is bounded per provider. */
  readonly bootTimeoutMs: number;
  /**
   * After a restart of this FLUJO: what exists for an unfinished creation, found by the names `create` uses.
   * `null` when nothing exists.
   */
  find(account: ProviderAccount, machineKey: string, partial: Record<string, string>, options?: ProviderCallOptions): Promise<ProviderMachine | null>;
  /**
   * Whether the account has this machine or its data, also while the machine is off. Absent where there is only one
   * account.
   */
  holds?(account: ProviderAccount, machineKey: string, partial: Record<string, string>, options?: ProviderCallOptions): Promise<boolean>;
  /** Removes what `find` found or `create` left behind when it failed half way. */
  cleanup(account: ProviderAccount, machineKey: string, partial: Record<string, string>, options?: ProviderCallOptions): Promise<void>;
  /**
   * Machine-side safety for sleep-when-idle machines: pushes the provider's own stop time forward while the machine
   * is used or working, so it stops by itself when this FLUJO is off and not while it works.
   */
  keepAlive?(account: ProviderAccount, ref: FleetProviderMachineRef, untilMs: number, options?: ProviderCallOptions): Promise<void>;
  /**
   * Applies `ref.power` and `ref.idleMinutes` at the provider (restart policy, autostop, stop time). Absent where the
   * power mode only matters at the next start.
   */
  setPower?(account: ProviderAccount, ref: FleetProviderMachineRef, options?: ProviderCallOptions): Promise<void>;
}

/** FLUJO needs about 2 GB to run comfortably and 4 GB to build projects; these are the sizes every provider offers. */
export const FLEET_BASE_SIZES: Record<'small' | 'medium' | 'large', FleetMachineSize> = {
  small: { cpus: 2, memoryGb: 4, diskGb: 20 },
  medium: { cpus: 2, memoryGb: 8, diskGb: 20 },
  large: { cpus: 4, memoryGb: 16, diskGb: 40 },
};

export const HOURS_PER_MONTH = 730;
