/** Shared package build DTOs. Types only; backend operations remain with their services. */
import type { FlujoPackage } from './package';

// ---------------------------------------------------------------------------
// Public shapes
// ---------------------------------------------------------------------------

/** What the user ticked in the wizard's "Select contents" step. */
export interface PackageSelection {
  flowIds?: string[];
  modelIds?: string[];
  mcpServerNames?: string[];
  plannedExecutionIds?: string[];
}

export type PackageEntityType = 'flow' | 'model' | 'mcpServer' | 'plannedExecution';

export interface AutoAddedRef {
  type: PackageEntityType;
  id: string;
  /** Human-readable reason the item was pulled in automatically. */
  reason: string;
}

/** What a person should know about the package. The page says it in their language. */
export type PackageNote =
  /** Something uses a part that was deleted. */
  | { kind: 'gone'; type: PackageEntityType; usedBy: string }
  /** The package names the app but does not bring it. */
  | { kind: 'app-stays'; name: string; why: 'only-here' | 'by-hand' | 'other-machine' }
  /** An AI that answers only here: whoever installs the package chooses one of theirs. */
  | { kind: 'ai-stays'; name: string }
  /** A text that looks private and is still in the package. */
  | { kind: 'private-left'; text: string };

/** A setting that cannot be in a package, by the part it belongs to. */
export interface PackageProblem {
  /** Absent when it is about the package itself. */
  part?: { type: PackageEntityType; name: string };
  kind: 'private-name' | 'key-inside' | 'setting';
  /** The setting, for `kind: 'setting'`. */
  setting?: string;
}

/** Result of walking a selection to its full dependency closure. */
export interface ResolvedSelection {
  flowIds: string[];
  modelIds: string[];
  mcpServerNames: string[];
  plannedExecutionIds: string[];
  autoAdded: AutoAddedRef[];
  notes: PackageNote[];
}

/** Package metadata gathered by the wizard's "Metadata" step. */
export interface PackageMetadataInput {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  publisher?: string;
  tags?: string[];
}

export interface BuildManifestResult {
  ok: boolean;
  /** Canonical JSON of the validated package (present on success). */
  json?: string;
  package?: FlujoPackage;
  resolved: ResolvedSelection;
  /** Why there is no package. */
  problems: PackageProblem[];
  notes: PackageNote[];
}
