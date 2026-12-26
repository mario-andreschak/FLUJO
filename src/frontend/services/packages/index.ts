/**
 * Frontend service for the package-creation wizard (issue #194).
 *
 * Thin fetch wrapper over the local-only `/api/packages/resolve` and
 * `/api/packages/build` routes, following the flowService singleton pattern
 * (list/preview reads swallow errors; build returns a structured result).
 */
import { createLogger } from '@/utils/logger';
import { lazyBrowserService } from '@/frontend/services/lazyBrowserService';
import type {
  BuildManifestResult,
  PackageMetadataInput,
  PackageSelection,
  ResolvedSelection,
} from '@/shared/types/package/build';
import type { PackageSecret } from '@/shared/types/package/secrets';
import type { SecretProposal } from '@/shared/types/package/secretProposal';
import type { InstallSummary, KeptSettings } from '@/shared/types/package/install';
import type { PackageGlobal } from '@/shared/types/package/package';
import type { RegistryPackageSearchResult } from '@/shared/types/package/registry';

const log = createLogger('frontend/services/packages');

/** Where a package comes from: the directory, a file, or the file it was installed from earlier. */
export type PackagePlace = { packageId: string } | { manifest: unknown } | { packageName: string };

export interface DeriveSecretsResult {
  proposals: SecretProposal[];
  warnings: string[];
}

/** A pickable candidate value for the manual-secret picker (issue #285). */
export interface SecretValueCandidate {
  source: string;
  location: string;
  text: string;
}

export interface ResolveResult {
  resolved: ResolvedSelection;
  secrets: PackageSecret[];
  globals: PackageGlobal[];
}

class PackageService {
  /** Walk a selection to its full dependency closure. */
  async resolve(selection: PackageSelection): Promise<ResolveResult> {
    const response = await fetch('/api/packages/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(selection),
    });
    const body = await response.json();
    if (!response.ok) {
      throw new Error(body?.error || `HTTP ${response.status}`);
    }
    return body as ResolveResult;
  }

  /**
   * Derive content-secret proposals for the "Secret review" step (issue #195).
   * The optional `modelIdentifier` enables the model-driven pass (which sends
   * packaged content to that provider).
   */
  async deriveSecrets(
    selection: PackageSelection,
    options: { modelIdentifier?: string; enableEntropy?: boolean; enableRepoSlug?: boolean } = {},
  ): Promise<DeriveSecretsResult> {
    const response = await fetch('/api/packages/derive-secrets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        selection,
        modelIdentifier: options.modelIdentifier,
        enableEntropy: options.enableEntropy,
        enableRepoSlug: options.enableRepoSlug,
      }),
    });
    const body = await response.json();
    if (!response.ok) {
      throw new Error(body?.error || `HTTP ${response.status}`);
    }
    return body as DeriveSecretsResult;
  }

  /**
   * Enumerate pickable candidate values for the "Add a secret manually" value
   * picker (issue #285). Returns only plaintext already present in the packaged
   * content — never API keys or MCP env/header values.
   */
  async scanTargets(selection: PackageSelection): Promise<SecretValueCandidate[]> {
    const response = await fetch('/api/packages/scan-targets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ selection }),
    });
    const body = await response.json();
    if (!response.ok) {
      throw new Error(body?.error || `HTTP ${response.status}`);
    }
    return (body?.candidates ?? []) as SecretValueCandidate[];
  }

  /** Search/browse published packages on the hosted registry (issue #198 follow-up). */
  async searchRegistry(params: { q?: string; tag?: string; page?: number; pageSize?: number } = {}): Promise<RegistryPackageSearchResult> {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.tag) qs.set('tag', params.tag);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    const response = await fetch(`/api/packages/search${qs.toString() ? `?${qs.toString()}` : ''}`);
    const body = await response.json();
    if (!response.ok) {
      throw new Error(body?.error || `HTTP ${response.status}`);
    }
    return body as RegistryPackageSearchResult;
  }

  /**
   * Install a package from the online registry (issue #198) or from a file. Two-phase: call
   * with `consentGranted: false` (or omitted) first for a dry-run preview of
   * the manifest contents + required secrets, then again with
   * `consentGranted: true` and the collected secret values to actually install.
   */
  async install({ from, ...input }: {
    from: PackagePlace;
    version?: string;
    secrets?: Record<string, string>;
    modelMappings?: Record<string, string>;
    /**
     * Bulk DISPLAY-NAME renames (issue #407). Flow entries are keyed by the
     * manifest-local flow id, planned-execution entries by the manifest
     * execution name. Sending them on the dry-run returns the validated
     * preview (`preview.renameErrors`) without mutating anything.
     */
    renames?: {
      flows?: Record<string, string>;
      plannedExecutions?: Record<string, string>;
    };
    consentGranted?: boolean;
    /** The preview's `reviewDigest`; the install refuses a changed package. */
    reviewDigest?: string;
  }): Promise<InstallSummary> {
    const response = await fetch('/api/packages/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'packageId' in from ? 'registry' : 'file', ...from, ...input }),
    });
    const body = await response.json();
    if (!response.ok && body?.ok === undefined) {
      throw new Error(body?.error || `HTTP ${response.status}`);
    }
    return body as InstallSummary;
  }

  /**
   * After an update kept a setting of the person: takes the one of the package instead, or brings the person's back.
   * An AI whose key belongs to the other address then needs one.
   */
  async takeChange(change: Pick<KeptSettings, 'type' | 'id'> & { packageName: string; whose: 'package' | 'mine' }): Promise<{ needsKey: boolean }> {
    const response = await fetch('/api/packages/install/changes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(change),
    });
    const { error, code, needsKey = false } = await response.json().catch(() => ({})) as { error?: string; code?: string; needsKey?: boolean };
    if (response.ok) return { needsKey };
    throw Object.assign(new Error(error ?? `HTTP ${response.status}`), { code });
  }

  /** Build the package manifest; returns the structured build result. */
  async build(
    selection: PackageSelection,
    metadata: PackageMetadataInput,
    acceptedSecrets: SecretProposal[] = [],
    globals: PackageGlobal[] = [],
    excludedSecrets: string[] = [],
  ): Promise<BuildManifestResult> {
    const response = await fetch('/api/packages/build', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ selection, metadata, acceptedSecrets, globals, excludedSecrets }),
    });
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) {
      const text = await response.text();
      log.error('Package build returned a non-JSON response', {
        status: response.status,
        contentType,
        preview: text.slice(0, 200),
      });
      throw new Error(`Package build failed: HTTP ${response.status} returned a non-JSON response`);
    }
    const body = (await response.json()) as BuildManifestResult & { error?: string };
    if (!response.ok && body?.ok === undefined) {
      throw new Error(body?.error || `HTTP ${response.status}`);
    }
    return body;
  }
}

const lazyPackageService = lazyBrowserService('PackageService', () => new PackageService());

export const getPackageService = lazyPackageService.get;
export const packageService = lazyPackageService.service;

export type { PackageSelection, ResolvedSelection, InstallSummary };
