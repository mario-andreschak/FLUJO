import { getCurrentWorkspace } from '@/utils/workspace';

/** Tells who asked that something was saved: the storage key or the collection it went to, and its workspace. */
type SaveListener = (name: string, workspace: string) => void;

const host = globalThis as typeof globalThis & { __flujoSaveListeners?: Set<SaveListener> };
const listeners = (): Set<SaveListener> => (host.__flujoSaveListeners ??= new Set());

/** `listener` runs inside the work that saved, right after the save, and must not throw or wait. */
export function onSaved(listener: SaveListener): () => void {
  listeners().add(listener);
  return () => { listeners().delete(listener); };
}

export function noteSaved(name: string): void {
  for (const listener of listeners()) listener(name, getCurrentWorkspace());
}
