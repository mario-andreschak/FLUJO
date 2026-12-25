import type { MeetingMotion, MeetingRecord } from '@/shared/types/meeting';
import { agentsMayStartTeams, TEAMS_NOT_SWITCHED_ON } from '@/backend/execution/flow/handlers/meetingTools';
import { continueWorkOf } from '@/backend/services/accounts/context';
import { runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { withMeetingControlLock } from '@/backend/services/meetings/controlLock';
import { meetingEventBus } from '@/backend/services/meetings/MeetingEventBus';
import { getMeeting, saveMeeting } from '@/backend/services/meetings/store';
import { createLogger } from '@/utils/logger';
import { workspaceCacheKey } from '@/utils/workspace';

const log = createLogger('backend/execution/meeting/meetingTeams');

const teamService = () => import('@/backend/services/ultrateam');

function awaitsTeam(motion: MeetingMotion): boolean {
  return motion.kind === 'commission-team' && motion.status === 'accepted' && !motion.teamId && !motion.teamError;
}

async function settleMotion(meetingId: string, motionId: string, result: Pick<MeetingMotion, 'teamId' | 'teamError'>): Promise<void> {
  await withMeetingControlLock(meetingId, async () => {
    const meeting = await getMeeting(meetingId);
    const motion = meeting?.motions.find((candidate) => candidate.id === motionId);
    if (!meeting || !motion || !awaitsTeam(motion)) return;
    Object.assign(motion, result);
    if (result.teamError) {
      const event = await meetingEventBus.emit(meetingId, {
        type: 'breakout:completed',
        audience: 'public',
        childMeetingId: motionId,
        childKind: 'ultrateam',
        participantIds: meeting.participants.map((participant) => participant.id),
        summary: `The team the meeting asked for did not start: ${result.teamError}`,
        eventId: `${motionId}:team-not-started`,
      });
      meeting.lastEventSeq = Math.max(meeting.lastEventSeq, event.seq);
    }
    await saveMeeting(meeting);
  });
}

async function startTeamFor(meeting: MeetingRecord, motion: MeetingMotion): Promise<string> {
  const { attachTeamToMeeting, listMeetingUltrateams, startUltrateamTeam } = await teamService();
  const started = (await listMeetingUltrateams(meeting.id))
    .find((team) => team.sink?.kind === 'meeting' && team.sink.motionId === motion.id);
  if (started?.sink?.kind === 'meeting') {
    await attachTeamToMeeting(started, started.sink);
    return started.teamId;
  }
  if (!agentsMayStartTeams(meeting.policy)) throw new Error(TEAMS_NOT_SWITCHED_ON);
  if (meeting.status === 'cancelled') throw new Error('The meeting was stopped first.');
  const { teamId } = await startUltrateamTeam({
    meetingId: meeting.id,
    goal: motion.proposal?.trim() || motion.reason?.trim() || `Follow up on "${meeting.title}"`,
    title: `Meeting team · ${meeting.title.slice(0, 60)}`,
    members: [
      { name: 'planner', role: 'lead' },
      { name: 'builder', role: 'builder' },
      { name: 'reviewer', role: 'reviewer' },
    ],
  }, { motionId: motion.id });
  return teamId;
}

async function startPendingTeams(meetingId: string): Promise<void> {
  const meeting = await getMeeting(meetingId);
  if (!meeting) return;
  await continueWorkOf(meeting, () => runForLinkedMachine(meeting.startedByMachine ?? meeting.runsForMachine, async () => {
    for (const motion of meeting.motions.filter(awaitsTeam)) {
      const result = await startTeamFor(meeting, motion).then(
        (teamId) => ({ teamId }),
        (error: unknown) => ({ teamError: error instanceof Error ? error.message : String(error) }),
      );
      await settleMotion(meetingId, motion.id, result);
    }
  }));
}

const host = globalThis as typeof globalThis & { __flujoMeetingTeamStarts?: Map<string, Promise<void>> };

/**
 * Starts the team of every accepted `commission-team` motion that has none yet. A motion names its team, and a team
 * its motion, so a restart in between neither loses the team nor starts it twice; a team that cannot start shows in
 * the meeting with the reason.
 */
export async function startAcceptedTeams(meetingId: string): Promise<void> {
  const starts = (host.__flujoMeetingTeamStarts ??= new Map<string, Promise<void>>());
  const key = workspaceCacheKey('meeting-team-starts', meetingId);
  const run = (starts.get(key) ?? Promise.resolve())
    .then(() => startPendingTeams(meetingId))
    .catch((error) => log.warn('Could not start a meeting\'s teams yet; opening the meeting tries again', { meetingId, error }));
  starts.set(key, run);
  await run;
  if (starts.get(key) === run) starts.delete(key);
}

/** Stop in a meeting also ends the turns of its teams; continuing the meeting lets them go on where they were. */
export async function holdMeetingTeams(meetingId: string): Promise<void> {
  const { holdUltrateam, listMeetingUltrateams } = await teamService();
  await Promise.all((await listMeetingUltrateams(meetingId))
    .filter((team) => team.status === 'working')
    .map((team) => holdUltrateam(team.teamId)));
}

export async function resumeMeetingTeams(meetingId: string): Promise<void> {
  const { listMeetingUltrateams, resumeTeamOfContinuedMeeting } = await teamService();
  await Promise.all((await listMeetingUltrateams(meetingId))
    .filter((team) => team.status === 'paused' && team.pausedBy === 'chat-stopped')
    .map((team) => resumeTeamOfContinuedMeeting(team.teamId, meetingId)));
}
