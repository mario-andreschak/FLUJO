import { createLogger } from '@/utils/logger';
import { modelCache } from '../cache';
import type { NormalizedModel } from '@/shared/types/model/response';
import { antigravityInputs } from '@/shared/types/model/antigravityInputs';
import { groupAntigravityEfforts } from '@/shared/types/model/antigravityEffort';
import { hasExecutionExtensionContext, ExecutionExtensionError } from '@/backend/execution/extensions';
import { assertHostAccess } from '@/backend/services/accounts/hostAccess';
import { ANTIGRAVITY_CLI_VERSION, antigravityProfileFor, isAntigravityCliInstalled, resolveAgyRuntime, type AntigravityProfile } from './antigravityAcpProfile';
import { antigravityProblem, isAntigravityProblem } from './antigravityAcpErrors';
import { antigravitySignInGeneration, listAntigravityModels } from './antigravityAcpPool';
import { assertAntigravitySignInUse } from './antigravitySignIn';

const log = createLogger('backend/services/model/adapters/antigravityCliDiscovery');

export type AntigravityRuntimeProblem = 'missing' | 'outdated' | 'unsupported' | 'incompatible' | 'unavailable';
export interface AntigravityRuntimeStatus {
  configuredVersion: string; installed: boolean; verified: boolean; actualVersion: string | null;
  /** Present when the runtime cannot be used: a fixed code and a message written by FLUJO. */
  problem?: { code: AntigravityRuntimeProblem; message: string };
}

const UNAVAILABLE_MESSAGE = 'FLUJO could not start a compatible Antigravity CLI. Check internet access and installation permissions, or repair the official agy installation, then retry.';
const PROBLEMS: Readonly<Record<string, AntigravityRuntimeProblem>> = {
  agy_missing: 'missing', agy_outdated: 'outdated', agy_unsupported_major: 'unsupported', agy_incompatible: 'incompatible',
};

/** Only FLUJO's own runtime problems carry a code; their text is fixed. */
function runtimeProblem(error: unknown): NonNullable<AntigravityRuntimeStatus['problem']> {
  const code = isAntigravityProblem(error) ? PROBLEMS[error.code] : undefined;
  return code && isAntigravityProblem(error) ? { code, message: error.message } : { code: 'unavailable', message: UNAVAILABLE_MESSAGE };
}

/** The runtime line of Test model: the checked binary and its version, without starting a conversation. */
export async function inspectAntigravityRuntime(): Promise<AntigravityRuntimeStatus> {
  if (hasExecutionExtensionContext()) throw new ExecutionExtensionError('execution_model_adapter_forbidden');
  const status: AntigravityRuntimeStatus = { configuredVersion: ANTIGRAVITY_CLI_VERSION,
    installed: isAntigravityCliInstalled(), verified: false, actualVersion: null };
  try {
    await assertHostAccess('command-line-model');
    const { version } = await resolveAgyRuntime();
    status.installed = true;
    status.actualVersion = version;
    status.verified = true;
  } catch (error) {
    // A missing or changed runtime is unavailable, never a successful probe.
    status.installed = isAntigravityCliInstalled();
    status.problem = runtimeProblem(error);
    const version = (error as { version?: unknown }).version;
    if (typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version)) status.actualVersion = version;
  }
  return status;
}

export function normalizeAntigravityCatalog(value: unknown): NormalizedModel[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Antigravity returned an unsupported model catalog.');
  const envelope = value as { models?: unknown; entitlementVerified?: unknown };
  if (envelope.entitlementVerified !== false || !Array.isArray(envelope.models)
      || !envelope.models.length || envelope.models.length > 512) throw new Error('Antigravity returned an unsupported model catalog.');
  const seen = new Set<string>();
  const listed = envelope.models.map((record: unknown) => {
    if (!record || typeof record !== 'object') throw new Error('Antigravity returned an unsupported model catalog.');
    const model = record as { id?: unknown; name?: unknown };
    if (typeof model.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(model.id)
        || typeof model.name !== 'string' || !model.name.trim() || model.name.length > 500
        || /[\x00-\x1f\x7f]/.test(model.name) || seen.has(model.id)) throw new Error('Antigravity returned an unsupported model catalog.');
    seen.add(model.id);
    return { id: model.id, name: model.name };
  });
  return groupAntigravityEfforts(listed).map(model => ({
    ...model,
    ...antigravityInputs(model.id),
    supportsTools: true,
    description: 'Listed by the verified Antigravity runtime. Account or API-key access must be tested separately.',
  }));
}

/** The last list each runtime/profile identity returned, used when a refresh fails briefly. */
const LAST_KNOWN_TTL_MS = 24 * 60 * 60 * 1000;
const LAST_KNOWN_LIMIT = 32;
const lastKnownCatalogs = new Map<string, { models: NormalizedModel[]; at: number }>();
const STALE_DESCRIPTION = 'Listed earlier by the Antigravity CLI. The latest list could not be loaded; reload to try again.';

function rememberCatalog(key: string, models: NormalizedModel[]): void {
  lastKnownCatalogs.delete(key);
  lastKnownCatalogs.set(key, { models, at: Date.now() });
  while (lastKnownCatalogs.size > LAST_KNOWN_LIMIT) lastKnownCatalogs.delete(lastKnownCatalogs.keys().next().value!);
}

/** Known catalog failures that a retry or the last known catalog can bridge. */
export function isTransientAntigravityFailure(error: unknown): boolean {
  return (error as { transient?: unknown } | undefined)?.transient === true;
}

async function readCatalog(profile: AntigravityProfile, apiKey: string, retrySignIn: boolean): Promise<NormalizedModel[]> {
  const read = async () => normalizeAntigravityCatalog({
    models: (await listAntigravityModels(profile, apiKey, { retrySignIn })).models, entitlementVerified: false,
  });
  try {
    return await read();
  } catch (error) {
    if (!isTransientAntigravityFailure(error)) throw error;
    await new Promise(resolve => setTimeout(resolve, 1000));
    return read();
  }
}

/**
 * The models agy offers for this API key, or for the computer's Google sign-in
 * when there is none. Throws `AntigravityProblem('sign_in_required')` when agy
 * is not signed in to Google: the setup screens offer sign-in on that code.
 * agy opens Google's page by itself when it is asked and nobody is signed in,
 * so only what the person asks for tries a missing sign-in again (`retrySignIn`).
 */
export async function fetchAntigravityCliModels(apiKey: string, { retrySignIn = false }: { retrySignIn?: boolean } = {}): Promise<NormalizedModel[]> {
  if (hasExecutionExtensionContext()) throw new ExecutionExtensionError('execution_model_adapter_forbidden');
  if (apiKey.includes('${global:')) throw antigravityProblem('api_key_missing');
  // Without a key the list comes from the computer's Google sign-in: check before using it.
  if (!apiKey) await assertAntigravitySignInUse();
  await assertHostAccess('command-line-model');
  const profile = await antigravityProfileFor(apiKey);
  // Verification precedes cached results: a changed runtime cannot keep an earlier list alive.
  const { version } = await resolveAgyRuntime();
  const identity = { baseUrl: '', provider: 'antigravity-cli', adapter: 'antigravity-cli',
    profileId: `antigravity-acp:${version}:${profile.id}:${antigravitySignInGeneration(profile.id)}`,
    credentialFingerprint: modelCache.credentialFingerprint(profile.id) };
  const cached = modelCache.get(identity);
  if (cached) return cached;
  const lastKnownKey = JSON.stringify([identity.profileId, identity.credentialFingerprint]);
  let models: NormalizedModel[];
  try {
    models = await readCatalog(profile, apiKey, retrySignIn);
  } catch (error) {
    const lastKnown = lastKnownCatalogs.get(lastKnownKey);
    if (!lastKnown || !isTransientAntigravityFailure(error) || Date.now() - lastKnown.at > LAST_KNOWN_TTL_MS) throw error;
    log.warn('Antigravity model list refresh failed; showing the last known list');
    return lastKnown.models.map(model => ({ ...model, description: STALE_DESCRIPTION }));
  }
  modelCache.set(identity, models);
  rememberCatalog(lastKnownKey, models);
  return models;
}

/** Test-only: forget last known catalogs. */
export function _clearAntigravityCatalogsForTests(): void {
  lastKnownCatalogs.clear();
}
