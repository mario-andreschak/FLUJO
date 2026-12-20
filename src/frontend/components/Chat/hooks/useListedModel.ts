"use client";

import { useEffect, useState } from 'react';
import { modelService } from '@/frontend/services/model';
import type { Model, NormalizedModel } from '@/shared/types/model';
import { getProviderProfile, resolveModelAdapter } from '@/shared/types/model/provider';

const listings = new Map<string, Promise<NormalizedModel | undefined>>();

function readListing(key: string, model: Model): Promise<NormalizedModel | undefined> {
  const known = listings.get(key);
  if (known) return known;
  const profile = getProviderProfile(model.provider, model.adapter);
  const listing = modelService.fetchProviderModels(model.baseUrl ?? '', model.id, undefined, undefined, profile.id, true)
    .then((models) => models.find((candidate) => candidate.id === model.name))
    .catch(() => {
      listings.delete(key);
      return undefined;
    });
  listings.set(key, listing);
  return listing;
}

/**
 * What the model's own connection lists for it. Only Codex and Antigravity list the effort levels
 * a model takes, so nothing is asked for other models. Without an answer the general levels stay.
 */
export function useListedModel(model: Model | null, wanted: boolean): { listed?: NormalizedModel; loading: boolean } {
  const [answer, setAnswer] = useState<{ key: string; listed?: NormalizedModel } | null>(null);
  const adapter = model && !model.fallbackPolicy ? resolveModelAdapter(model.provider, model.adapter) : null;
  const key = model && (adapter === 'codex-cli' || adapter === 'antigravity-cli')
    ? JSON.stringify([model.id, adapter, model.name])
    : null;
  const answered = answer?.key === key;

  useEffect(() => {
    if (!wanted || !key || !model || answered) return undefined;
    let cancelled = false;
    void readListing(key, model).then((listed) => {
      if (!cancelled) setAnswer({ key, listed });
    });
    return () => { cancelled = true; };
  }, [answered, key, model, wanted]);

  return {
    listed: answered ? answer?.listed : undefined,
    loading: wanted && key !== null && !answered,
  };
}
