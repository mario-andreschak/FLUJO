/**
 * Ultrateam (#1706 step 5): a team of FLUJO agents on a FACTORY board, started
 * from a chat. See teamSpec (what a team is), teamRunner (how it runs),
 * teamTools (the chat's team tools) and teamView (what the screens show).
 */
import { listUltrateams } from './teamStore';
import { sweepUltrateams } from './teamRunner';
import { loadUltrateamChats, registerUltrateamTools } from './teamTools';

export { checkUltrateamProposal } from './teamSpec';
export { listChatUltrateams, listUltrateams, loadUltrateam } from './teamStore';
export { pauseUltrateam, resumeUltrateam, stopUltrateam, stopUltrateamMember, startUltrateam } from './teamRunner';
export { loadUltrateamSettings, saveUltrateamSettings, ULTRATEAM_TOOL_SET } from './teamTools';
export { viewUltrateam } from './teamView';

/**
 * Once at start-up and then every minute, per workspace: the team tools are
 * registered, chats that asked for teams keep them, every working team goes on
 * (after a restart, or when its runner ended for any reason) and messages that
 * could not reach their chat are delivered.
 */
export async function sweepUltrateamRuntime(): Promise<void> {
  registerUltrateamTools();
  loadUltrateamChats(await listUltrateams());
  await sweepUltrateams();
}
