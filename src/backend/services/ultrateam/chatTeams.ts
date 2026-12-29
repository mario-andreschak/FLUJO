import { listUltrateams, ultrateamIndex, type UltrateamIndexEntry } from './teamStore';

/** What a chat needs of its teams. The program that runs teams is loaded only when there is one. */
const teamService = () => import('@/backend/services/ultrateam');

export const ultrateamToolSetName = (teamId: string, member: string): string => `ultrateam.${teamId}.${member}`;

/** Stops what the teams of a chat do, or only those started since then. Answers with the ones that were at work. */
export async function holdTeams(conversationId: string, startedSince?: number): Promise<string[]> {
  const hasTeam = [...(await ultrateamIndex.checked()).values()].some((team) => team.open && team.conversationId === conversationId);
  return hasTeam ? (await teamService()).holdTeamsOfChat(conversationId, startedSince) : [];
}

export async function letHeldTeamsGoOn(conversationId: string, teamIds: readonly string[] | undefined): Promise<void> {
  if (teamIds?.length) await (await teamService()).resumeTeamsOnUndo(conversationId, teamIds);
}

/** The chat of a team member on this computer can be opened and written in before its first turn. */
export async function bringToMemberChat(conversationId: string): Promise<void> {
  const mayHaveIt = ({ memberChats }: UltrateamIndexEntry) => memberChats?.includes(conversationId) ?? true;
  for (const record of await listUltrateams(mayHaveIt)) {
    for (const member of record.members) {
      if (member.outside) continue;
      const isCurrent = !member.machineId && member.childConversationId === conversationId;
      const former = isCurrent ? undefined
        : member.formerOccupants?.find((entry) => !entry.machineId && entry.childConversationId === conversationId);
      if (!isCurrent && !former) continue;
      const model = former?.model ?? member.model;
      const { ensureRestingHelperConversation } = await import('@/backend/execution/flow/helperAgents/startHelper');
      await ensureRestingHelperConversation({
        parentConversationId: record.conversationId,
        childConversationId: conversationId,
        label: member.name,
        ...(model ? { model } : {}),
        ...(member.apps ? { apps: member.apps } : {}),
        modelOverrides: member.effort ? { reasoningEffort: member.effort } : null,
        toolSets: [ultrateamToolSetName(record.teamId, member.name)],
        deliverToParent: false,
      });
      return;
    }
  }
}
