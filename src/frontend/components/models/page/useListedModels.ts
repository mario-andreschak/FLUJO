import { useEffect, useState } from 'react';
import { useMay } from '@/frontend/access/rights';
import { useDebouncedValue, useInterval } from '@/frontend/hooks/timing';
import { modelService } from '@/frontend/services/model';
import { MASKED_API_KEY } from '@/shared/types/constants';
import type { Model } from '@/shared/types/model';
import { getProviderProfile, supportsProviderModelDiscovery } from '@/shared/types/model/provider';
import type { NormalizedModel } from '@/shared/types/model/response';

export type ListedModels =
  | { kind: 'none' }
  | { kind: 'loading' }
  | { kind: 'listed'; models: NormalizedModel[] }
  | { kind: 'failed'; error: unknown };

const NONE: ListedModels = { kind: 'none' };
const LOADING: ListedModels = { kind: 'loading' };

/** Typed keys and addresses are asked for once the person has stopped typing. */
const TYPING_MS = 400;
/** ChatGPT offers new models without a word; the list follows while it is open. */
const CHATGPT_AGAIN_MS = 60_000;

/** The models a connection offers. Asks its provider only while `wanted`, because some start a program for it. */
export function useListedModels(connection: Pick<Model, 'id' | 'name' | 'provider' | 'adapter' | 'baseUrl' | 'ApiKey'>, {
  wanted, keyIsMissing, keyChosenHere = false,
}: { wanted: boolean; keyIsMissing: boolean; keyChosenHere?: boolean }) {
  const profile = getProviderProfile(connection.provider, connection.adapter);
  const typedKey = connection.ApiKey === MASKED_API_KEY ? undefined : connection.ApiKey?.trim();
  // An empty key means Antigravity's own sign-in; elsewhere it means the saved one.
  const apiKey = typedKey || (profile.id === 'antigravity-cli' && typedKey === '' ? '' : undefined);
  const mayAsk = useMay('edit');
  const canAsk = wanted && mayAsk && supportsProviderModelDiscovery(profile, connection.baseUrl)
    && (profile.id !== 'gemini-native' || !keyIsMissing);
  const wantedNow = JSON.stringify(canAsk ? [connection.id, profile.id, connection.baseUrl ?? '', apiKey ?? null, keyChosenHere] : null);
  const question = useDebouncedValue(wantedNow, TYPING_MS);
  const [round, setRound] = useState(0);
  const [answer, setAnswer] = useState<{ question: string; listed: ListedModels }>();

  useEffect(() => {
    if (question === 'null') return undefined;
    let isShown = true;
    const [id, profileId, address, key, chosen] = JSON.parse(question) as [string, string, string, string | null, boolean];
    modelService.fetchProviderModels(address, id, undefined, key ?? undefined, profileId, true, chosen).then(
      models => { if (isShown) setAnswer({ question, listed: { kind: 'listed', models } }); },
      error => { if (isShown) setAnswer({ question, listed: { kind: 'failed', error } }); },
    );
    return () => { isShown = false; };
  }, [question, round]);
  useInterval(() => setRound(count => count + 1), canAsk && profile.id === 'codex' ? CHATGPT_AGAIN_MS : null);

  const listed = !canAsk ? NONE : answer?.question === wantedNow ? answer.listed : LOADING;
  return {
    listed,
    askAgain: () => {
      setAnswer(undefined);
      setRound(count => count + 1);
    },
  };
}

export const listedModel = (listed: ListedModels, name: string | undefined): NormalizedModel | undefined =>
  listed.kind === 'listed'
    ? listed.models.find(({ id }) => id === name)
      ?? (name && !name.includes(':') ? listed.models.find(({ id }) => id === `${name}:latest`) : undefined)
    : undefined;

/** Everything the provider says about one model. A model chosen from the list drops what was known about the one before. */
export function factsOfListed(model: NormalizedModel, isChosen: boolean): Partial<Model> {
  const { contextWindow, maxTokens, passedOnTo, supportsTools, supportedParameters, inputModalities, outputModalities, visionInputCapability } = model;
  const facts = { supportsTools, supportedParameters, inputModalities, outputModalities, visionInputCapability };
  const limits = { contextWindow, maxTokens, passedOnTo };
  const known = (values: Partial<Model>) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
  return { ...known(facts), ...(isChosen ? limits : known(limits)) };
}
