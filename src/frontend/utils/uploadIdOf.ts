import { v4 as uuidv4 } from 'uuid';
import { workspaceStorageKey } from './workspaceSelection';

/** The same file picked again, also after the page was closed, goes on where its upload stopped. */
export function uploadIdOf(file: File, purpose: string): { id: string; forget: () => void } {
  const key = workspaceStorageKey(purpose);
  const name = JSON.stringify([file.name, file.size, file.lastModified]);
  const forget = () => { try { localStorage.removeItem(key); } catch { return; } };
  try {
    const [knownName, knownId] = JSON.parse(localStorage.getItem(key) ?? '[]') as string[];
    if (knownName === name && knownId) return { id: knownId, forget };
    const id = uuidv4();
    localStorage.setItem(key, JSON.stringify([name, id]));
    return { id, forget };
  } catch {
    return { id: uuidv4(), forget };
  }
}
