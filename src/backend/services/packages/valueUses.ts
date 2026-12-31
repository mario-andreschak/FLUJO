import { installRegistryServer } from '@/backend/services/mcp/registryInstall';
import { keyDestinationNames } from '@/shared/types/model/keyDestination';
import { isModelAdapter, isModelProvider } from '@/shared/types/model/provider';
import { SECRET_PLACEHOLDER_REGEX } from '@/shared/types/package/constants';
import type { PackageValueUse } from '@/shared/types/package/install';
import type { FlujoPackage, PackagedMcpServer } from '@/shared/types/package/package';
import { partKey } from './keepChanges';

/** Every secret name a server's env/header declarations reference. */
export function serverSecretRefs(server: PackagedMcpServer): string[] {
  return [...server.envDeclarations, ...(server.headerDeclarations ?? [])]
    .map((d) => d.secretRef)
    .filter((v): v is string => typeof v === 'string' && v.length > 0);
}

/** Every host-global name a server's env/header declarations reference. */
function serverGlobalRefs(server: PackagedMcpServer): string[] {
  return [...server.envDeclarations, ...(server.headerDeclarations ?? [])]
    .map((d) => d.globalVar)
    .filter((v): v is string => typeof v === 'string' && v.length > 0);
}

type Place = Pick<PackageValueUse, 'addresses' | 'runsHere'>;
export const at = (url: string | undefined): Place => (url ? { addresses: keyDestinationNames({ baseUrl: url }) } : { runsHere: true });

/** Only the registry knows whether an app it lists runs here or at an address. Without its answer the place stays unnamed. */
async function placeOf({ transport, installOrigin: { sourceType, ref, name: listedAs, url } }: PackagedMcpServer): Promise<Place> {
  if (sourceType === 'remote') return at(url);
  if (sourceType === 'github') return at(undefined);
  const { plan } = await installRegistryServer(ref ?? listedAs ?? '', undefined, { resolveOnly: true, preferredTransport: transport }).catch(() => ({ plan: undefined }));
  return plan ? at(plan.serverUrl) : {};
}

/** Which packaged entities depend on each declared secret / host global. `placesHere` names, by `partKey`, those that stay where they are. */
export async function buildDependencyIndex(manifest: FlujoPackage, placesHere: ReadonlyMap<string, Place> = new Map()): Promise<Record<'secrets' | 'globals', Map<string, PackageValueUse[]>>> {
  const secrets = new Map<string, PackageValueUse[]>();
  const globals = new Map<string, PackageValueUse[]>();
  const add = (index: Map<string, PackageValueUse[]>, key: string, entry: PackageValueUse) => {
    if (!key) return;
    const list = index.get(key) ?? [];
    if (!list.some((e) => e.type === entry.type && e.name === entry.name)) list.push(entry);
    index.set(key, list);
  };

  const servers = await Promise.all((manifest.mcpServers ?? []).map(async (server) => {
    const use: PackageValueUse = { type: 'server', name: server.name, ...placesHere.get(partKey({ type: 'server', id: server.name })) ?? await placeOf(server) };
    return { server, use };
  }));
  for (const { server, use } of servers) {
    for (const name of serverSecretRefs(server)) add(secrets, name, use);
    for (const name of serverGlobalRefs(server)) add(globals, name, use);
  }
  const models = (manifest.models ?? []).map((model) => {
    const use: PackageValueUse = {
      type: 'model', name: model.displayName || model.name,
      ...placesHere.get(partKey({ type: 'model', id: model.id })) ?? {
        addresses: keyDestinationNames({
          baseUrl: model.baseUrl,
          ...(isModelProvider(model.provider) ? { provider: model.provider } : {}),
          ...(isModelAdapter(model.adapter) ? { adapter: model.adapter } : {}),
        }),
      },
    };
    if (model.apiKeyRef.kind === 'secret') add(secrets, model.apiKeyRef.secret, use);
    if (model.apiKeyRef.kind === 'global') add(globals, model.apiKeyRef.var, use);
    return { model, use };
  });

  // Free-text `{{secret.NAME}}` placeholders inside flows / planned executions.
  const scanPlaceholders = (value: unknown, entry: PackageValueUse) => {
    const serialized = (() => {
      try {
        return JSON.stringify(value ?? '');
      } catch {
        return '';
      }
    })();
    const re = new RegExp(SECRET_PLACEHOLDER_REGEX.source, 'g');
    let match: RegExpExecArray | null;
    while ((match = re.exec(serialized)) !== null) add(secrets, match[1], entry);
    const globalRe = /\$\{global:([A-Za-z0-9_.-]+)\}/g;
    let globalMatch: RegExpExecArray | null;
    while ((globalMatch = globalRe.exec(serialized)) !== null) add(globals, globalMatch[1], entry);
  };
  for (const { server, use } of servers) scanPlaceholders(server, use);
  for (const { model, use } of models) scanPlaceholders([model, manifest.modelExtras?.[model.id]], use);
  for (const packaged of manifest.flows ?? []) {
    scanPlaceholders(packaged.flow, { type: 'flow', name: packaged.flow?.name ?? '' });
  }
  for (const pe of manifest.plannedExecutions ?? []) {
    scanPlaceholders(pe, { type: 'plannedExecution', name: pe.name });
  }

  return { secrets, globals };
}
