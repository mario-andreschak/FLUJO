// The apps a run works with, also when one of them was deleted meanwhile.
import { followAppNames } from '@/backend/execution/flow/appNamesInChat';
import { workStartedAt } from '@/backend/execution/flow/conversationStateRegistry';
import { bringBackDeletedApps } from '@/backend/services/mcp/deletedApps';
import type { Flow } from '@/shared/types/flow';
import { appsOfStep } from '@/utils/shared/whereUsed';
import { pushStepNotice } from './flujoControlMessage';
import type { SharedState } from './types';

/** The apps wired to a step, and those it was given for this run. */
function appsAtStep({ nodes, edges }: Flow, stepId: string | undefined): Set<string> {
  const wired = new Set(edges.flatMap(({ source, target }) => source === stepId ? [target] : target === stepId ? [source] : []));
  return new Set(nodes
    .filter(({ id, type }) => id === stepId || (type === 'mcp' && wired.has(id)))
    .flatMap(appsOfStep));
}

/**
 * Brings back the apps that were deleted after this work began. Answers those of
 * the next step that are gone for good, so that the talk can say so.
 */
export async function keepAppsOfRun(state: SharedState): Promise<string[]> {
  const { flowSnapshot } = await followAppNames(state);
  if (!flowSnapshot) return [];
  const gone = await bringBackDeletedApps([...new Set(flowSnapshot.nodes.flatMap(appsOfStep))], workStartedAt(state));
  if (gone.length === 0) return [];
  const atStep = appsAtStep(flowSnapshot, state.currentNodeId);
  return gone.filter((name) => atStep.has(name));
}

/** One line in the talk names the apps that are gone, for the person and for the AI. True when the talk has a new message. */
export function tellAboutMissingApps(state: SharedState, gone: readonly string[]): boolean {
  const told = new Set(state.messages.flatMap(({ missingApps }) => missingApps ?? []));
  const missingApps = gone.filter((name) => !told.has(name));
  if (missingApps.length === 0) return false;
  const names = missingApps.map((name) => JSON.stringify(name)).join(', ');
  pushStepNotice(state, 'missing_app', `These apps were deleted, so their tools are not there any more: ${names}. Go on without them, and say what you could not do.`, state.currentNodeId, { missingApps });
  return true;
}
