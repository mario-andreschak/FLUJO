import { useEffect, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { dropBundle, keepBundle, waitingBundles, type WaitingBundle } from '@/frontend/services/mcp/waitingBundles';
import { discardUpload } from '@/frontend/utils/uploadInParts';
import { holdLock } from '@/frontend/utils/windowLock';
import { createLogger } from '@/utils/logger';

const log = createLogger('frontend/components/mcp/page/useWaitingBundles');
const notKept = (error: unknown) => log.warn('This browser does not keep bundles over a reload', { error });

/** Only one window works with a bundle. Another one takes it over when that window is gone. */
function whenOurs(id: string, take: () => void): () => void {
  if (navigator.locks) return holdLock(`flujo-app-bundle:${id}`, 'exclusive', take);
  take();
  return () => undefined;
}

/** The bundle files somebody chose, one after the other. They are still there after a reload of the page. */
export function useWaitingBundles() {
  const [bundles, setBundles] = useState<readonly WaitingBundle[]>([]);
  const letGo = useRef(new Map<string, () => void>());

  useEffect(() => {
    const ours = letGo.current;
    let isOpen = true;
    const takeOver = async ({ id }: WaitingBundle) => {
      const bundle = (await waitingBundles()).find(kept => kept.id === id);
      if (bundle && isOpen) setBundles(waiting => [...waiting, bundle]);
    };
    void waitingBundles().then(kept => {
      if (isOpen) for (const bundle of kept) if (!ours.has(bundle.id)) ours.set(bundle.id, whenOurs(bundle.id, () => void takeOver(bundle).catch(notKept)));
    }).catch(notKept);
    return () => {
      isOpen = false;
      for (const release of ours.values()) release();
      ours.clear();
    };
  }, []);

  const addBundles = (files: readonly File[]) => {
    const chosen = files.map(file => ({ id: uuidv4(), file }));
    setBundles(waiting => [...waiting, ...chosen]);
    for (const bundle of chosen) {
      letGo.current.set(bundle.id, whenOurs(bundle.id, () => undefined));
      void keepBundle(bundle).catch(notKept);
    }
  };
  const forgetBundle = ({ id }: WaitingBundle) => {
    setBundles(waiting => waiting.filter(bundle => bundle.id !== id));
    discardUpload(id);
    void dropBundle(id).catch(notKept).finally(() => {
      letGo.current.get(id)?.();
      letGo.current.delete(id);
    });
  };
  return { bundle: bundles[0], addBundles, forgetBundle };
}
