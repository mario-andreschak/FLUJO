import { DEFAULT_WORKSPACE } from '@/frontend/utils/workspaceSelection';
import type { GoneWorkspace } from '@/shared/types/gone';

/** What is known of a workspace that is not there. Nothing when it was never deleted, which the first one cannot be, or is gone for good. */
export async function deletedWorkspace(name: string): Promise<GoneWorkspace | undefined> {
  if (name === DEFAULT_WORKSPACE) return undefined;
  try {
    const response = await fetch(`/api/workspaces/deleted/${encodeURIComponent(name)}`);
    if (!response.ok) return undefined;
    const gone = await response.json() as Partial<GoneWorkspace>;
    return typeof gone.name === 'string' ? { ...gone, name: gone.name } : undefined;
  } catch {
    return undefined;
  }
}
