import { MASKED_API_KEY } from '@/shared/types/constants';
import type { Model } from '@/shared/types/model';
import { antigravityInputs } from '@/shared/types/model/antigravityInputs';
import type { ModelChanges } from '@/shared/types/model/changes';
import { sameKeyDestination, type KeyDestination } from '@/shared/types/model/keyDestination';
import { PROVIDER_PROFILES, getProviderProfile, resolveModelAdapter, supportsLocalModelAuth } from '@/shared/types/model/provider';
import { ANY_KEY, needsNoKey } from '@/shared/types/model/connection';

type ConnectionFields = Pick<Model, 'provider' | 'adapter' | 'baseUrl' | 'azureApiVersion' | 'name'>;

/** The parts of a connection that only work together, so they are saved together. */
export interface ConnectionDraft extends ConnectionFields {
  /** Missing while the saved key stays. */
  key?: string;
  /** A shared key goes only to the place it was chosen for. */
  keyFor?: KeyDestination;
  /** What the provider says about the chosen model. */
  facts?: Partial<Model>;
}

export const draftOf = ({ provider, adapter, baseUrl, azureApiVersion, name }: Model): ConnectionDraft => ({
  provider, adapter: resolveModelAdapter(provider, adapter), baseUrl: baseUrl ?? '', azureApiVersion: azureApiVersion ?? '', name,
});

const USUAL_ADDRESSES = new Set(PROVIDER_PROFILES.map(({ baseUrl }) => baseUrl));

const isOwnAddress = (address: string | undefined): address is string => address !== undefined && !USUAL_ADDRESSES.has(address.trim());

/** The address a service usually has, when another one is written there. */
export const usualAddressOf = (draft: ConnectionDraft): string | undefined => {
  const { baseUrl } = profileOf(draft);
  return baseUrl && baseUrl !== draft.baseUrl?.trim() ? baseUrl : undefined;
};

/** Goes over to another service with the address that belongs to it. An address the person wrote stays, also past a service without one. */
export function withService(draft: ConnectionDraft, saved: Model, profileId: string): ConnectionDraft {
  const profile = PROVIDER_PROFILES.find(({ id }) => id === profileId);
  if (!profile) return draft;
  const toAntigravity = profile.adapter === 'antigravity-cli';
  const fromAntigravity = draft.adapter === 'antigravity-cli' && !toAntigravity;
  const backToSaved = profile.provider === saved.provider && profile.adapter === resolveModelAdapter(saved.provider, saved.adapter);
  const own = [draft.baseUrl || saved.baseUrl].find(isOwnAddress);
  return {
    ...draft,
    provider: profile.provider,
    adapter: profile.adapter,
    baseUrl: profile.showBaseUrl && own ? own : profile.baseUrl,
    azureApiVersion: profile.defaultApiVersion ?? '',
    facts: {
      ...draft.facts,
      ...(toAntigravity ? { ...antigravityInputs(draft.name), supportsTools: true } : {}),
      ...(fromAntigravity ? (backToSaved
        ? { inputModalities: saved.inputModalities, visionInputCapability: saved.visionInputCapability, supportsTools: saved.supportsTools }
        : { inputModalities: undefined, visionInputCapability: undefined }) : {}),
    },
  };
}

export interface DraftKey {
  /** What the field shows and what is sent: the saved key as dots, a shared one by name, a typed one. */
  value: string;
  /** The saved or chosen key belongs to this other place. */
  belongsTo?: KeyDestination;
  isOptional: boolean;
  /** This service takes no key at all. */
  isNotUsed: boolean;
}

export function keyOf(draft: ConnectionDraft, saved: Model): DraftKey {
  const savedKey = saved.ApiKey?.trim() ? (saved.ApiKey.includes('${global:') ? saved.ApiKey : MASKED_API_KEY) : '';
  const value = draft.key ?? savedKey;
  const goesTo = draft.key === undefined ? (savedKey ? saved : undefined) : draft.keyFor;
  const belongsTo = goesTo && !sameKeyDestination(goesTo, draft) ? goesTo : undefined;
  const isNotUsed = needsNoKey({ ...saved, ...draft, ApiKey: '' });
  return {
    value: belongsTo ? '' : value,
    belongsTo,
    isOptional: isNotUsed || supportsLocalModelAuth(resolveModelAdapter(draft.provider, draft.adapter)),
    isNotUsed,
  };
}

/** Clearing the field after the address changed brings the saved key back for its own place. */
export const withTypedKey = (draft: ConnectionDraft, saved: Model, key: string): ConnectionDraft => ({
  ...draft, keyFor: undefined, key: !key && !sameKeyDestination(saved, draft) ? undefined : key,
});

export const withSharedKey = (draft: ConnectionDraft, key: string): ConnectionDraft => ({
  ...draft, key, keyFor: { provider: draft.provider, adapter: draft.adapter, baseUrl: draft.baseUrl },
});

export type ConnectionProblem = 'name' | 'azureAddress' | 'azureHttps' | 'azureVersion' | 'key';

export function problemsOf(draft: ConnectionDraft, saved: Model, isNew: boolean): ConnectionProblem[] {
  const isAzure = draft.adapter === 'azure';
  const address = draft.baseUrl?.trim() ?? '';
  const key = keyOf(draft, saved);
  return [
    ...(!draft.name.trim() ? ['name' as const] : []),
    ...(isAzure && !URL.canParse(address) ? ['azureAddress' as const] : []),
    ...(isAzure && URL.canParse(address) && new URL(address).protocol !== 'https:' ? ['azureHttps' as const] : []),
    ...(isAzure && !draft.azureApiVersion?.trim() ? ['azureVersion' as const] : []),
    ...(isNew && !key.isOptional && !key.value.trim() ? ['key' as const] : []),
  ];
}

export function changesOf(draft: ConnectionDraft, saved: Model): ModelChanges {
  const before = draftOf(saved);
  const key = keyOf(draft, saved);
  const fields = (['provider', 'adapter', 'baseUrl', 'azureApiVersion', 'name'] as const).filter(field => draft[field] !== before[field]);
  const { passedOnTo, ...said } = draft.facts ?? {};
  const isSaidField = (field: string): field is keyof typeof said => Object.hasOwn(said, field);
  const facts = Object.fromEntries(
    Object.keys(said)
      .filter(isSaidField)
      .map(field => [field, said[field] ?? null] as const)
      .filter(([field, next]) => JSON.stringify(next) !== JSON.stringify(saved[field] ?? null)),
  );
  const hasNewKey = draft.key !== undefined || key.belongsTo !== undefined;
  const needsNone = key.isNotUsed && !key.value.trim() && (hasNewKey || fields.length > 0);
  return {
    ...facts,
    ...(passedOnTo || (saved.passedOnTo && fields.length > 0) ? { passedOnTo: passedOnTo ?? null } : {}),
    ...Object.fromEntries(fields.map(field => [field, draft[field]])),
    ...(hasNewKey || needsNone ? {
      ApiKey: needsNone ? ANY_KEY : key.value,
      ...(draft.keyFor && !key.belongsTo ? { keyChosenHere: true } : {}),
    } : {}),
  };
}

export const profileOf = (draft: ConnectionDraft) => getProviderProfile(draft.provider, draft.adapter);
