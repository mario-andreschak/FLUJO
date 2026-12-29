/**
 * Ultrateam (#1706 step 5): a team of FLUJO agents on a FACTORY board, started
 * from a chat or the API. See teamSpec (what a team is), teamRunner (how it
 * runs), teamMembers (changing a team at work), taskChanges (changing its tasks), remoteMembers (members on other
 * machines), teamTools (the chat's team tools) and teamView (what the screens
 * show).
 */
import { ultrateamIndex } from './teamStore';
import { sweepUltrateams } from './teamRunner';
import { loadUltrateamChats, registerUltrateamTools } from './teamTools';

export { checkUltrateamProposal } from './teamSpec';
export { hasUltrateamEnded, listChatUltrateams, listMeetingUltrateams, listUltrateams, loadUltrateam, ultrateamIndex } from './teamStore';
export {
  bringToMemberChat, deleteUltrateamsOfChat, holdTeamsOfChat, holdTeamsOfDeletedChat, holdUltrateam, pauseUltrateam, resumeTeamOfContinuedMeeting, resumeTeamsOfRestoredChat, resumeTeamsOnUndo, resumeUltrateam, stopUltrateam, stopUltrateamMember, startUltrateam, ultrateamFleetSummary, wakeWaitingUltrateamMembers,
} from './teamRunner';
export {
  addUltrateamMember, addUltrateamTask, memberMachineChoices, messageUltrateamLead, replaceUltrateamMember, retireUltrateamMember, setUltrateamMember, startUltrateamTeam,
} from './teamMembers';
export { changeUltrateamTask } from './taskChanges';
export { attachTeamToMeeting } from './meetingSink';
export { UltrateamActionError } from './teamErrors';
export { pageUltrateamEvents, readEventsLimit } from './teamEvents';
export { listTeamModelChoices } from './teamChat';
export { loadUltrateamSettings, saveUltrateamSettings } from './teamSettings';
export { ULTRATEAM_TOOL_SET } from './teamTools';
export { viewUltrateam } from './teamView';

/**
 * Once at start-up and then every minute, per workspace: the team tools are
 * registered, chats that asked for teams keep them, every working team goes on
 * (after a restart, or when its runner ended for any reason) and messages that
 * could not reach their chat are delivered.
 */
export async function sweepUltrateamRuntime(): Promise<void> {
  registerUltrateamTools();
  loadUltrateamChats((await ultrateamIndex.checked()).values());
  await sweepUltrateams();
}
