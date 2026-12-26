import { useSyncExternalStore } from 'react';
import { reach } from '@/frontend/services/reach';

/** False while FLUJO does not answer this window: what is shown is the last that was known. */
export const useIsReached = (): boolean => useSyncExternalStore(reach.watch, reach.is, () => true);
