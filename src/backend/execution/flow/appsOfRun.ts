// The apps a run works with, also when one of them cannot be used right now.
import { followAppNames } from '@/backend/execution/flow/appNamesInChat';
import { agentOfChat } from '@/backend/execution/flow/chatSetup/agentOfChat';
import { workStartedAt } from '@/backend/execution/flow/conversationStateRegistry';
import { bringBackDeletedApps } from '@/backend/services/mcp/deletedApps';
import type { MissingApp } from '@/shared/types/mcp/missingApp';
import { appsOfStep } from '@/utils/shared/whereUsed';
import { pushStepNotice } from './flujoControlMessage';
import type { SharedState } from './types';

/** Brings back the apps that were deleted after this work began. */
export async function keepAppsOfRun(state: SharedState): Promise<void> {
  const agent = await agentOfChat(await followAppNames(state));
  if (agent) await bringBackDeletedApps([...new Set(agent.nodes.flatMap(appsOfStep))], workStartedAt(state));
}

function inWords({ name, why, values = [], away }: MissingApp): string {
  const app = `The app ${JSON.stringify(name)}`;
  switch (why) {
    case 'not_here': return `${app} is not here.`;
    case 'off': return `${app} is switched off.`;
    case 'updating': return `${app} is being updated.`;
    case 'sign_in': return `${app} needs somebody to sign in first.`;
    case 'values': return `${app} still needs a value from a person: ${values.join(', ')}.`;
    case 'away': return `${app} is on ${away?.machine ? `the computer ${JSON.stringify(away.machine)}` : 'another computer'}: ${away?.said}`;
    case 'host_only': return `${app} can only be started by people who may use the computer FLUJO runs on.`;
    case 'approval': return `${app} has to be allowed by a person first.`;
    case 'waits_for_yes': return `${app} waits until somebody who may see keys says that it may use the shared value ${values.join(', ')}.`;
    case 'broken': return `${app} does not start.`;
  }
}

/** Says in the talk which apps of this step cannot be used and why, for the person and for the AI: once, until that changes. */
export function tellAboutMissingApps(state: SharedState, appsOfThisStep: readonly string[], missing: readonly MissingApp[]): void {
  const known = state.missingApps ?? [];
  const missingApps = missing.filter(({ name, why, away }) => !known.some((app) => app.name === name && app.why === why && app.away?.code === away?.code));
  state.missingApps = [...known.filter(({ name }) => !appsOfThisStep.includes(name)), ...missing.map((app) => ({ ...app, runId: state.logicalRunId }))];
  if (missingApps.length === 0) return;
  const content = `${missingApps.map(inWords).join(' ')} ${missingApps.length > 1 ? 'Their' : 'Its'} tools are not there for now. Go on without them, and say what you could not do.`;
  const message = pushStepNotice(state, 'missing_app', content, state.currentNodeId, { missingApps });
  const node = state.currentNodeId ? { nodeId: state.currentNodeId } : undefined;
  state.emit?.({ type: 'message', message, messageOrigin: 'internal', node });
}
