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
  if (response.ok) return response.json() as Promise<Answer>;
  const { error } = await response.json().catch(() => ({})) as { error?: string };
  throw new Error(error ?? `HTTP ${response.status}`);
}

/** Agents, automations and apps can use what is gone or back now. */
function tellTheWindow() {
  flowService.forgetFlows();
  window.dispatchEvent(new Event(MODEL_CATALOG_CHANGED_EVENT));
}

/** Asks until the work is over. Says now and then how far it is, and `undefined` while the connection is gone. */
async function* follow(path: string, body: object): AsyncGenerator<Deletion | undefined> {
  for (;;) {
    const now = await ask<Deletion>(path, body).catch((error: unknown) => {
      if (error instanceof TypeError) return undefined;
      throw error;
    });
    const isOver = now?.isDone && now.undo?.isDone !== false;
    if (isOver) tellTheWindow();
    if (!now) await new Promise((resolve) => { setTimeout(resolve, AGAIN_AFTER_MS); });
    yield now;
    if (isOver) return;
  }
}

/** The server does both to the end without the page, and asking again changes nothing. */
export const deletionsService = {
  /** What is being deleted or brought back right now, also by a page that is closed. */
  running: () => ask<Deletion[]>(''),
  /** Deletes these things, or goes on watching. */
  delete: (id: string, things: readonly ThingToDelete[]) => follow('', { id, things }),
  /** Brings back what went, also while the deletion is still under way. */
  undo: (id: string) => follow(`/${id}/undo`, {}),
};
