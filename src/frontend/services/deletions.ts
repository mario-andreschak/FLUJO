import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { MODEL_CATALOG_CHANGED_EVENT } from '@/frontend/services/model';
import { flowService } from '@/frontend/services/flow';
import type { Deletion, ThingToDelete } from '@/shared/types/deletion';

const ADDRESS = '/api/deletions';
const AGAIN_AFTER_MS = 1000;

async function ask<Answer>(path: string, body?: object): Promise<Answer> {
  const response = await fetch(withWorkspaceUrl(ADDRESS + path), body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const answer = await response.json().catch(() => ({})) as Answer & { error?: string };
  if (!response.ok) throw new Error(answer.error ?? `HTTP ${response.status}`);
  return answer;
}

/** The connection can be gone for a moment. The server goes on meanwhile, and asking again changes nothing. */
async function askUntilAnswered(deletion: Pick<Deletion, 'id' | 'things'>): Promise<Deletion> {
  for (;;) {
    try {
      return await ask<Deletion>('', deletion);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      await new Promise((resolve) => { setTimeout(resolve, AGAIN_AFTER_MS); });
    }
  }
}

/** Agents, automations and apps can use what is gone or back now. */
function tellTheWindow() {
  flowService.forgetFlows();
  window.dispatchEvent(new Event(MODEL_CATALOG_CHANGED_EVENT));
}

export const deletionsService = {
  /** What is being deleted right now, also by a page that is closed. */
  running: () => ask<Deletion[]>(''),
  /** Deletes these things, or goes on watching. Says now and then how far it is, the last time at its end. */
  async* follow(id: string, things: readonly ThingToDelete[]): AsyncGenerator<Deletion> {
    for (;;) {
      const now = await askUntilAnswered({ id, things });
      if (now.isDone) tellTheWindow();
      yield now;
      if (now.isDone) return;
    }
  },
  /** Also while it is still under way. Answers why something could not come back. */
  async undo(id: string, trashIds: readonly string[]): Promise<string[]> {
    const { failed } = await ask<{ failed: string[] }>(`/${id}/undo`, { trashIds });
    tellTheWindow();
    return failed;
  },
};
