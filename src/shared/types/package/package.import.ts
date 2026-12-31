/**
 * Re-import an exported package manifest back into the creation wizard.
 *
 * Exporting is lossy in exactly one direction: secret VALUES are redacted (by
 * design). Everything the wizard needs to reconstruct a run is still in the
 * manifest — the packaged flows/models/servers/planned executions carry their
 * original host ids/names, and the metadata step's fields are top-level. So a
 * manifest can restore the selection, the metadata and WHICH secrets were
 * accepted (by name), which is what makes iterating on a package practical:
 * export → tweak → re-import instead of re-walking every step by hand.
 *
 * Pure/isomorphic like the rest of `src/shared/types/package/` — the wizard
 * imports this directly in the browser.
 */
import { appCalled, type NamedMcpApp } from '../mcp/mcp';
import { IDENTIFIER_REGEX } from './constants';
import type { FlujoPackage } from './package';
import { readPackage, type PackageReadProblem } from './package.read';

function toEntitySecretName(prefix: string, raw: string): string {
  const cleaned = `${prefix}_${raw}`
    .toUpperCase()
    .replace(/[^A-Z0-9_.-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const name = cleaned || `${prefix}_SECRET`;
  return IDENTIFIER_REGEX.test(name) ? name : `${prefix}_SECRET`;
}

/** The entity ids/names that currently exist on this host. */
export interface AvailableEntities {
  flowIds: readonly string[];
  modelIds: readonly string[];
  mcpServerNames: readonly string[];
  mcpServers?: readonly NamedMcpApp[];
  plannedExecutionIds: readonly string[];
}

/** A wizard selection restored from a manifest. */
export interface ImportedSelection {
  flowIds: string[];
  modelIds: string[];
  mcpServerNames: string[];
  plannedExecutionIds: string[];
}

/** Metadata-step values restored from a manifest. */
export interface ImportedMetadata {
  name: string;
  version: string;
  description: string;
  tags: string[];
}

export interface WizardDraft {
  selection: ImportedSelection;
  metadata: ImportedMetadata;
  /**
   * Names of every secret the manifest declared. The wizard re-runs the content
   * scan against live entities and auto-accepts the rows whose suggested name
   * appears here, reproducing the previous export's redaction choices.
   */
  secretNames: string[];
  globalDescriptions: Record<string, string>;
  excludedSecrets: string[];
  /** Entities the manifest referenced that no longer exist on this host. */
  missing: Array<{ type: 'flow' | 'model' | 'mcpServer' | 'plannedExecution'; label: string }>;
}

/**
 * Map a validated manifest to a wizard draft, keeping only entities that still
 * exist locally (the wizard can only select live entities). Anything gone is
 * reported in `missing` so the user learns why the selection shrank instead of
 * silently exporting less than last time.
 */
export function packageToWizardDraft(pkg: FlujoPackage, available: AvailableEntities): WizardDraft {
  const liveFlows = new Set(available.flowIds);
  const liveModels = new Set(available.modelIds);
  const liveServers = new Set(available.mcpServerNames);
  const namedServers: readonly NamedMcpApp[] = available.mcpServers
    ?? available.mcpServerNames.map((name) => ({ name }));
  const livePlanned = new Set(available.plannedExecutionIds);
  const declaredSecrets = new Set((pkg.secrets ?? []).map((s) => s.name));
  const renamedSecrets = new Map<string, string>();

  const missing: WizardDraft['missing'] = [];
  const excludedSecrets: string[] = [];
  const selection: ImportedSelection = {
    flowIds: [],
    modelIds: [],
    mcpServerNames: [],
    plannedExecutionIds: [],
  };

  for (const entry of pkg.flows ?? []) {
    const id = entry?.flow?.id;
    if (!id) continue;
    if (liveFlows.has(id)) selection.flowIds.push(id);
    else missing.push({ type: 'flow', label: entry.flow?.name ? `${entry.flow.name} (${id})` : id });
  }
  for (const model of pkg.models ?? []) {
    if (!model?.id) continue;
    if (liveModels.has(model.id)) {
      selection.modelIds.push(model.id);
      if (model.apiKeyRef?.kind === 'none') {
        const name = toEntitySecretName('MODEL', model.displayName || model.name || model.id);
        if (!declaredSecrets.has(name) && !excludedSecrets.includes(name)) excludedSecrets.push(name);
      }
    } else missing.push({ type: 'model', label: model.displayName || model.name || model.id });
  }
  for (const server of pkg.mcpServers ?? []) {
    if (!server?.name) continue;
    const live = liveServers.has(server.name)
      ? server.name
      : appCalled(namedServers, server.name)?.name;
    if (live && liveServers.has(live)) {
      if (!selection.mcpServerNames.includes(live)) selection.mcpServerNames.push(live);
      for (const decl of [...(server.envDeclarations ?? []), ...(server.headerDeclarations ?? [])]) {
        if (live !== server.name && decl.secretRef) {
          renamedSecrets.set(decl.secretRef, toEntitySecretName('MCP', `${live}_${decl.name}`));
        } else if (decl.isSecret && !decl.secretRef && !decl.globalVar && !decl.globalTemplate) {
          const name = toEntitySecretName('MCP', `${live}_${decl.name}`);
          if (!declaredSecrets.has(name) && !excludedSecrets.includes(name)) excludedSecrets.push(name);
        }
      }
    } else {
      missing.push({ type: 'mcpServer', label: server.name });
    }
  }
  for (const pe of pkg.plannedExecutions ?? []) {
    const id = (pe as { id?: string })?.id;
    if (!id) continue;
    if (livePlanned.has(id)) selection.plannedExecutionIds.push(id);
    else missing.push({ type: 'plannedExecution', label: (pe as { name?: string }).name || id });
  }

  return {
    selection,
    metadata: {
      name: pkg.name ?? '',
      version: pkg.version ?? '',
      description: pkg.description ?? '',
      tags: pkg.tags ? [...pkg.tags] : [],
    },
    secretNames: (pkg.secrets ?? []).map((s) => renamedSecrets.get(s.name) ?? s.name).filter(Boolean),
    globalDescriptions: Object.fromEntries(
      (pkg.globals ?? [])
        .filter((g) => typeof g.description === 'string' && g.description.trim() !== '')
        .map((g) => [g.name, g.description!]),
    ),
    excludedSecrets,
    missing,
  };
}

/** Reads the text of a package file. Text that is no JSON is no package either. */
export function parseImportedPackage(text: string): { ok: true; package: FlujoPackage } | { ok: false; problem: PackageReadProblem } {
  try {
    return readPackage(JSON.parse(text));
  } catch {
    return { ok: false, problem: 'not-a-package' };
  }
}
