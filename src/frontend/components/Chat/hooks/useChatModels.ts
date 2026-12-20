"use client";

import { useCallback, useEffect, useMemo, useState } from 'react';
import { modelService } from '@/frontend/services/model';
import type { Model } from '@/shared/types/model';
import { materializeFallbackPolicy } from '@/shared/types/model/fallbackPolicy';

export interface ChatModels {
  all: Model[];
  /** The models a Quick Chat can run on: those that can use tools. */
  selectable: Model[];
  loading: boolean;
  failed: boolean;
  retry: () => void;
}

/**
 * The connected models, read again whenever `request` changes (for example each time a picker
 * opens), so a model added meanwhile shows up. Null reads nothing. A list that is already there
 * stays on screen while it is read again, also when that fails.
 */
export function useChatModels(request: string | null): ChatModels {
  const [all, setAll] = useState<Model[] | null>(null);
  const [failedRequest, setFailedRequest] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const current = request === null ? null : `${attempt}:${request}`;

  useEffect(() => {
    if (current === null) return undefined;
    let cancelled = false;
    const finish = (loaded: Model[] | null) => {
      if (cancelled) return;
      if (Array.isArray(loaded)) setAll(loaded);
      setFailedRequest(Array.isArray(loaded) ? null : current);
    };
    void modelService.tryLoadModels().then(finish, () => finish(null));
    return () => { cancelled = true; };
  }, [current]);

  const selectable = useMemo(
    () => (all ?? []).filter((model) => materializeFallbackPolicy(model, all ?? []).supportsTools !== false),
    [all],
  );
  const failed = all === null && current !== null && failedRequest === current;
  return {
    all: all ?? [],
    selectable,
    loading: all === null && current !== null && !failed,
    failed,
    retry: useCallback(() => setAttempt((value) => value + 1), []),
  };
}
