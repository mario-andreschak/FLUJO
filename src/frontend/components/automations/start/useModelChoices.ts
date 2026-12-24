import { useEffect, useState } from 'react';
import { modelService } from '@/frontend/services/model';
import type { Model } from '@/shared/types/model';

/** The AI models to choose from, read when a person first needs them. */
export function useModelChoices(isNeeded: boolean) {
  const [list, setList] = useState<Model[]>();
  const [isFailed, setIsFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!isNeeded) return undefined;
    let isShown = true;
    void modelService.tryLoadModels().then(models => {
      if (!isShown) return;
      setIsFailed(models === null);
      if (models) setList(models);
    }, () => { if (isShown) setIsFailed(true); });
    return () => { isShown = false; };
  }, [isNeeded, attempt]);
  return { list, isFailed, readAgain: () => setAttempt(attempt + 1) };
}
