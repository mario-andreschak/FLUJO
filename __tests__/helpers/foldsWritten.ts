import { waitUntil } from './waitFor';

const host = globalThis as typeof globalThis & { __flujoFoldsInPreparation?: ReadonlyMap<string, unknown> };

/** After a reply FLUJO may write the summary of the next fold ahead. Nothing of that runs on after this. */
export const foldsWritten = (): Promise<void> => waitUntil(() => !host.__flujoFoldsInPreparation?.size, { waitingFor: 'the folds that are written ahead' });
