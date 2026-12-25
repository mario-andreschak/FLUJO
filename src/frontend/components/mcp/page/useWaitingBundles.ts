import { useEffect, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { dropBundle, keepBundle, waitingBundles, type WaitingBundle } from '@/frontend/services/mcp/waitingBundles';
import { discardUpload } from '@/frontend/utils/uploadInParts';
import { createLogger } from '@/utils/logger';

const log = createLogger('frontend/components/mcp/page/useWaitingBundles');
const notKept = (error: unknown) => log.warn('This browser does not keep bundles over a reload', { error });

/** The bundle files somebody chose, one after the other. They are still there after a reload of the page. */
export function useWaitingBundles() {
  const [bundles, setBundles] = useState<readonly WaitingBundle[]>([]);
  useEffect(() => { void waitingBundles().then(kept => setBundles(chosen => [...kept, ...chosen]), notKept); }, []);
  const addBundles = (files: readonly File[]) => {
    const chosen = files.map(file => ({ id: uuidv4(), file }));
    setBundles(waiting => [...waiting, ...chosen]);
    for (const bundle of chosen) void keepBundle(bundle).catch(notKept);
  };
  const forgetBundle = ({ id }: WaitingBundle) => {
    setBundles(waiting => waiting.filter(bundle => bundle.id !== id));
    discardUpload(id);
    void dropBundle(id).catch(notKept);
  };
  return { bundle: bundles[0], addBundles, forgetBundle };
}
