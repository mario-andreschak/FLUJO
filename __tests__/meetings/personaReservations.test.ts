import { performance } from 'node:perf_hooks';
const routeMock = jest.fn();
const claimMock = jest.fn();
const releaseMock = jest.fn();
const renewMock = jest.fn();
const assertLeaseMock = jest.fn();
const commitLeaseMock = jest.fn();
const updateReferencesMock = jest.fn();
const completeActivityMock = jest.fn();
const cancelMailboxMock = jest.fn();
const getRevisionMock = jest.fn();
const getPersonaMock = jest.fn();
const getRoleVersionMock = jest.fn();
const pumpMock = jest.fn();

jest.mock('@/backend/services/enduringAgents/activityRuntime', () => {
  const {
    PersonaBusyError, PersonaRuntimeUnavailableError, PersonaLeaseLostError, PersonaRuntimeCorruptionError,
    PersonaRuntimeNotFoundError, isPersonaActivityLost,
  } = jest.requireActual('@/backend/services/enduringAgents/activityRuntime');
  return {
    PersonaBusyError,
    PersonaRuntimeUnavailableError,
    PersonaLeaseLostError,
    PersonaRuntimeCorruptionError,
    PersonaRuntimeNotFoundError,
    isPersonaActivityLost,
    routePersonaMailboxItem: (...args: unknown[]) => routeMock(...args),
    claimPersonaMailboxItem: (...args: unknown[]) => claimMock(...args),
    releasePersonaActivityLease: (...args: unknown[]) => releaseMock(...args),
    renewPersonaActivityLease: (...args: unknown[]) => renewMock(...args),
    assertPersonaActivityLease: (...args: unknown[]) => assertLeaseMock(...args),
    commitWithPersonaActivityLease: (...args: unknown[]) => commitLeaseMock(...args),
    updatePersonaActivityReferences: (...args: unknown[]) => updateReferencesMock(...args),
    completePersonaActivity: (...args: unknown[]) => completeActivityMock(...args),
    cancelPersonaMailboxItem: (...args: unknown[]) => cancelMailboxMock(...args),
  };
});

jest.mock('@/backend/services/enduringAgents/store', () => ({
  getBehaviorRevision: (...args: unknown[]) => getRevisionMock(...args),
  getPersona: (...args: unknown[]) => getPersonaMock(...args),
  isPersonaTurnedOff: async (id: string) => (await getPersonaMock(id))?.lifecycleState === 'disabled',
  getRoleVersion: (...args: unknown[]) => getRoleVersionMock(...args),
}));

jest.mock('@/backend/services/enduringAgents/personaDispatcher', () => ({
  pumpPersonaFlowDispatches: (...args: unknown[]) => pumpMock(...args),
}));

import {
  cancelMeetingPersonaReservations,
  completeMeetingPersonaReservations,
  MEETING_PERSONA_LEASE_TTL_MS,
  meetingPersonaReservationAttemptId,
  reserveMeetingPersonas,
  startMeetingPersonaHeartbeat,
  type MeetingPersonaReservation,
} from '@/backend/execution/meeting/personaReservations';
import {
  PersonaLeaseLostError,
  PersonaRuntimeCorruptionError,
  PersonaRuntimeNotFoundError,
  PersonaRuntimeUnavailableError,
} from '@/backend/services/enduringAgents/activityRuntime';
import { buildPersonaInstructionContext } from '@/backend/services/enduringAgents/personaInstructionContext';
import type { MeetingRecord } from '@/shared/types/meeting';

function snapshot(id: string) {
  return {
    id,
    name: id,
    nodes: [{ id: `${id}_start`, type: 'start', data: { type: 'start' } }],
    edges: [],
  };
}

function revision(personaId: string) {
  return {
    schemaVersion: 1,
    id: `revision_${personaId}`,
    behaviorId: `behavior_${personaId}`,
    personaId,
    slotKey: 'primary',
    revision: 1,
    contentHash: 'a'.repeat(64),
    flowSnapshot: snapshot(`flow_${personaId}`),
    source: { kind: 'role_version', roleVersionId: `role_${personaId}` },
    createdAt: 1,
  };
}

function persona(personaId: string) {
  return {
    id: personaId,
    name: `Persona ${personaId}`,
    mission: `Mission for ${personaId}.`,
    roleVersionId: `role_${personaId}`,
  };
}

function roleVersion(personaId: string) {
  return {
    id: `role_${personaId}`,
    name: `Role ${personaId}`,
    mission: `Role mission for ${personaId}.`,
    behaviorSlots: [{ key: 'primary' }],
  };
}

function meeting(): MeetingRecord {
  return {
    version: 1,
    id: 'meeting_reservation',
    title: 'Reservation council',
    openingPrompt: 'Coordinate.',
    status: 'draft',
    phase: 'draft',
    participants: [
      {
        id: 'participant_z',
        name: 'Zulu',
        personaId: 'persona_z',
        behaviorRevisionId: 'revision_persona_z',
        conversationId: 'conversation_z',
        role: 'participant',
        status: 'idle',
        lastDeliveredSeq: -1,
      },
      {
        id: 'participant_a',
        name: 'Alpha',
        personaId: 'persona_a',
        behaviorRevisionId: 'revision_persona_a',
        conversationId: 'conversation_a',
        role: 'participant',
        status: 'idle',
        lastDeliveredSeq: -1,
      },
    ],
    policy: {
      roundMode: 'barrier',
      entryMode: 'start-each-round',
      maxRounds: 1,
      concurrencyLimit: 2,
      errorStrategy: 'collect-all',
      moderatorMode: 'none',
      finishThreshold: 'majority',
      allSilentBehavior: 'finish',
    },
    roundNumber: 0,
    motions: [],
    lastEventSeq: -1,
    createdAt: 1,
    updatedAt: 1,
  };
}

function mailboxId(personaId: string): string {
  return `mailbox_${personaId}`;
}

function claimFor(personaId: string, participantId: string) {
  const activityId = `activity_${personaId}`;
  return {
    mailboxItem: {
      id: mailboxId(personaId),
      personaId,
      payloadRef: `meeting:meeting_reservation:${participantId}`,
    },
    activity: {
      id: activityId,
      personaId,
      behaviorId: `behavior_${personaId}`,
      behaviorRevisionId: `revision_${personaId}`,
    },
    lease: {
      id: `lease_${personaId}`,
      workspaceId: 'default',
      personaId,
      activityId,
      holderId: `holder_${personaId}`,
      fencingToken: 1,
    },
  };
}

function reservation(personaId = 'persona_a'): MeetingPersonaReservation {
  const participantId = personaId === 'persona_a' ? 'participant_a' : 'participant_z';
  const claim = claimFor(personaId, participantId) as any;
  return {
    meetingId: 'meeting_reservation',
    attemptId: meetingPersonaReservationAttemptId(meeting()),
    participantId,
    personaId,
    mailboxItemId: mailboxId(personaId),
    claim,
    fence: {
      workspaceId: 'default',
      personaId,
      activityId: claim.activity.id,
      leaseId: claim.lease.id,
      holderId: claim.lease.holderId,
      fencingToken: 1,
    },
    revision: revision(personaId) as any,
    instructionContext: buildPersonaInstructionContext({
      persona: persona(personaId) as any,
      roleVersion: roleVersion(personaId) as any,
      revision: revision(personaId) as any,
      activityId: claim.activity.id,
    }),
  };
}

const renewed = () => ({ expiresAt: Date.now() + MEETING_PERSONA_LEASE_TTL_MS });

beforeEach(() => {
  routeMock.mockReset();
  claimMock.mockReset();
  releaseMock.mockReset().mockResolvedValue(undefined);
  renewMock.mockReset().mockImplementation(async () => renewed());
  assertLeaseMock.mockReset().mockResolvedValue(undefined);
  commitLeaseMock.mockReset().mockImplementation(
    async (_fence: unknown, task: () => Promise<unknown>) => task(),
  );
  updateReferencesMock.mockReset().mockResolvedValue(undefined);
  completeActivityMock.mockReset().mockResolvedValue(undefined);
  cancelMailboxMock.mockReset().mockResolvedValue(undefined);
  getRevisionMock.mockReset().mockImplementation(async (id: string) => {
    const personaId = id.replace(/^revision_/, '');
    return revision(personaId);
  });
  getPersonaMock.mockReset().mockImplementation(async (personaId: string) => persona(personaId));
  getRoleVersionMock.mockReset().mockImplementation(async (id: string) => {
    const personaId = id.replace(/^role_/, '');
    return roleVersion(personaId);
  });
  pumpMock.mockReset().mockResolvedValue(undefined);
  routeMock.mockImplementation(async (input: { personaId: string; payloadRef: string }) => ({
    decision: 'queued',
    item: {
      id: mailboxId(input.personaId),
      personaId: input.personaId,
      payloadRef: input.payloadRef,
    },
  }));
});

describe('meeting Persona reservation coordinator', () => {
  it('restarts remaining participants without reserving or cancelling a retired Persona', async () => {
    const recovered = meeting();
    recovered.status = 'paused';
    recovered.participants[1].status = 'left';
    recovered.participants[1].personaRetired = true;
    claimMock.mockImplementation(async (input: { personaId: string }) =>
      claimFor(input.personaId, 'participant_z'));

    await expect(reserveMeetingPersonas(recovered)).resolves.toEqual([
      expect.objectContaining({ personaId: 'persona_z', participantId: 'participant_z' }),
    ]);
    expect(routeMock.mock.calls.map(([input]) => input.personaId)).toEqual(['persona_z']);
    expect(claimMock.mock.calls.map(([input]) => input.personaId)).toEqual(['persona_z']);

    routeMock.mockClear();
    cancelMailboxMock.mockClear();
    await cancelMeetingPersonaReservations(recovered);
    expect(routeMock.mock.calls.map(([input]) => input.personaId)).toEqual(['persona_z']);
    expect(cancelMailboxMock).toHaveBeenCalledWith(expect.objectContaining({
      personaId: 'persona_z',
    }));
    expect(cancelMailboxMock).not.toHaveBeenCalledWith(expect.objectContaining({
      personaId: 'persona_a',
    }));
  });

  it('derives a stable attempt id that advances with a recovered barrier', () => {
    const initial = meeting();
    const same = { ...initial, updatedAt: 999, status: 'paused' as const };
    const recovered = {
      ...initial,
      status: 'paused' as const,
      roundNumber: 1,
      lastEventSeq: 12,
      activeRound: {
        id: 'meeting_reservation-round-1',
        number: 1,
        phase: 'discussion' as const,
        status: 'completed' as const,
        snapshotSeq: 2,
        eligibleParticipantIds: ['participant_a', 'participant_z'],
        participantTurnIds: {},
        startedAt: 2,
        completedAt: 12,
      },
    };

    expect(meetingPersonaReservationAttemptId(same))
      .toBe(meetingPersonaReservationAttemptId(initial));
    expect(meetingPersonaReservationAttemptId(recovered))
      .not.toBe(meetingPersonaReservationAttemptId(initial));
    expect(meetingPersonaReservationAttemptId(initial, 2))
      .not.toBe(meetingPersonaReservationAttemptId(initial, 1));
    const prePinSnapshot = {
      ...initial,
      participants: initial.participants.map((participant) => {
        const { behaviorRevisionId: _pin, ...legacyParticipant } = participant;
        return legacyParticipant;
      }),
    };
    expect(meetingPersonaReservationAttemptId(prePinSnapshot))
      .not.toBe(meetingPersonaReservationAttemptId(initial));
  });

  it('claims in stable Persona order, attaches references, and refreshes the full reservation set', async () => {
    claimMock.mockImplementation(async (input: { personaId: string }) => {
      const participantId = input.personaId === 'persona_a' ? 'participant_a' : 'participant_z';
      return claimFor(input.personaId, participantId);
    });

    const reservations = await reserveMeetingPersonas(meeting());

    expect(routeMock.mock.calls.map(([input]) => input.personaId))
      .toEqual(['persona_a', 'persona_z']);
    expect(claimMock.mock.calls.map(([input]) => input.personaId))
      .toEqual(['persona_a', 'persona_z']);
    expect(claimMock.mock.calls.every(([input]) =>
      input.expectedMailboxItemId === mailboxId(input.personaId))).toBe(true);
    expect(updateReferencesMock).toHaveBeenCalledWith(expect.objectContaining({
      personaId: 'persona_a',
      meetingId: 'meeting_reservation',
      conversationId: 'conversation_a',
    }));
    expect(renewMock).toHaveBeenCalledTimes(2);
    expect(renewMock.mock.calls.every(([input]) =>
      input.ttlMs === MEETING_PERSONA_LEASE_TTL_MS)).toBe(true);
    expect(reservations.map((item) => item.meetingId))
      .toEqual(['meeting_reservation', 'meeting_reservation']);
    expect(new Set(reservations.map((item) => item.attemptId)).size).toBe(1);
    expect(reservations[0].instructionContext).toMatchObject({
      personaId: 'persona_a',
      activityId: 'activity_persona_a',
      behaviorRevisionId: 'revision_persona_a',
      roleVersionId: 'role_persona_a',
      personaName: 'Persona persona_a',
      roleName: 'Role persona_a',
    });
    expect(reservations[0].instructionContext.instruction)
      .toContain('# TRUSTED PERSONA CONTEXT');
  });

  it('waits for a Persona that is turned off, says so once, and starts as soon as it is on', async () => {
    let turnedOff = true;
    getPersonaMock.mockImplementation(async (id: string) => ({ ...persona(id), lifecycleState: turnedOff && id === 'persona_z' ? 'disabled' : 'idle' }));
    claimMock.mockImplementation(async (input: { personaId: string }) =>
      claimFor(input.personaId, input.personaId === 'persona_a' ? 'participant_a' : 'participant_z'));
    const onWaiting = jest.fn();
    jest.useFakeTimers();
    try {
      const reserving = reserveMeetingPersonas(meeting(), { onWaiting });
      await jest.advanceTimersByTimeAsync(10_000);
      expect(onWaiting.mock.calls).toEqual([['participant_z']]);
      expect(routeMock).not.toHaveBeenCalled();
      turnedOff = false;
      await jest.advanceTimersByTimeAsync(3_000);
      await expect(reserving).resolves.toHaveLength(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('serializes overlapping multi-Persona route-and-claim assembly', async () => {
    const firstMeeting = { ...meeting(), id: 'meeting_a' };
    const secondMeeting = { ...meeting(), id: 'meeting_b' };
    const queues = new Map<string, string[]>();
    const itemPayloads = new Map<string, string>();
    let signalFirstRoute!: () => void;
    let releaseFirstRoute!: () => void;
    const firstRouteEntered = new Promise<void>((resolve) => { signalFirstRoute = resolve; });
    const firstRouteGate = new Promise<void>((resolve) => { releaseFirstRoute = resolve; });

    routeMock.mockImplementation(async (input: {
      personaId: string;
      payloadRef: string;
      source: { sourceId: string };
    }) => {
      const itemId = `mailbox_${input.source.sourceId}_${input.personaId}`;
      const queue = queues.get(input.personaId) ?? [];
      queue.push(itemId);
      queues.set(input.personaId, queue);
      itemPayloads.set(itemId, input.payloadRef);
      if (input.source.sourceId === firstMeeting.id && input.personaId === 'persona_a') {
        signalFirstRoute();
        await firstRouteGate;
      }
      return {
        decision: 'queued',
        item: { id: itemId, personaId: input.personaId, payloadRef: input.payloadRef },
      };
    });
    claimMock.mockImplementation(async (input: {
      personaId: string;
      expectedMailboxItemId: string;
    }) => {
      const queue = queues.get(input.personaId) ?? [];
      if (queue[0] !== input.expectedMailboxItemId) return null;
      queue.shift();
      const participantId = input.personaId === 'persona_a' ? 'participant_a' : 'participant_z';
      const activityId = `activity_${input.expectedMailboxItemId}`;
      return {
        mailboxItem: {
          id: input.expectedMailboxItemId,
          personaId: input.personaId,
          payloadRef: itemPayloads.get(input.expectedMailboxItemId),
        },
        activity: {
          id: activityId,
          personaId: input.personaId,
          behaviorId: `behavior_${input.personaId}`,
          behaviorRevisionId: `revision_${input.personaId}`,
        },
        lease: {
          id: `lease_${input.expectedMailboxItemId}`,
          workspaceId: 'default',
          personaId: input.personaId,
          activityId,
          holderId: `holder_${input.expectedMailboxItemId}`,
          fencingToken: 1,
        },
      };
    });

    const first = reserveMeetingPersonas(firstMeeting);
    await firstRouteEntered;
    const second = reserveMeetingPersonas(secondMeeting);
    await Promise.resolve();
    await Promise.resolve();
    expect(routeMock).toHaveBeenCalledTimes(1);

    releaseFirstRoute();
    const [firstReservations, secondReservations] = await Promise.all([first, second]);
    expect(firstReservations).toHaveLength(2);
    expect(secondReservations).toHaveLength(2);
    expect(routeMock.mock.calls.map(([input]) => [input.source.sourceId, input.personaId]))
      .toEqual([
        ['meeting_a', 'persona_a'],
        ['meeting_a', 'persona_z'],
        ['meeting_b', 'persona_a'],
        ['meeting_b', 'persona_z'],
      ]);
    expect([...queues.values()].every((queue) => queue.length === 0)).toBe(true);
  });

  it('rejects and releases an Activity that does not match the durable meeting pin', async () => {
    const foreignRevision = {
      ...revision('persona_a'),
      id: 'revision_persona_a_rebound',
    };
    getRevisionMock.mockResolvedValue(foreignRevision);
    claimMock.mockImplementation(async (input: { personaId: string }) => {
      const claim = claimFor(input.personaId, 'participant_a');
      claim.activity.behaviorRevisionId = foreignRevision.id;
      return claim;
    });

    await expect(reserveMeetingPersonas(meeting())).rejects.toThrow(
      /pinned to Behavior revision revision_persona_a.*claimed revision_persona_a_rebound/i,
    );
    expect(releaseMock).toHaveBeenCalledWith(expect.objectContaining({
      personaId: 'persona_a',
      activityId: 'activity_persona_a',
    }));
  });

  it('rolls back a deterministic partial claim and never asks the runtime for unrelated work', async () => {
    claimMock.mockImplementation(async (input: { personaId: string }) => {
      if (input.personaId === 'persona_z') throw new Error('claim failed');
      return claimFor('persona_a', 'participant_a');
    });

    await expect(reserveMeetingPersonas(meeting())).rejects.toThrow('claim failed');

    expect(claimMock.mock.calls.map(([input]) => ({
      personaId: input.personaId,
      expectedMailboxItemId: input.expectedMailboxItemId,
    }))).toEqual([
      { personaId: 'persona_a', expectedMailboxItemId: 'mailbox_persona_a' },
      { personaId: 'persona_z', expectedMailboxItemId: 'mailbox_persona_z' },
    ]);
    expect(releaseMock).toHaveBeenCalledTimes(1);
    expect(releaseMock).toHaveBeenCalledWith(expect.objectContaining({
      personaId: 'persona_a',
      activityId: 'activity_persona_a',
    }));
    expect(updateReferencesMock).not.toHaveBeenCalled();
  });

  it('retries a busy all-or-none pass only after releasing every partial lease', async () => {
    let zuluAttempts = 0;
    const order: string[] = [];
    claimMock.mockImplementation(async (input: { personaId: string }) => {
      order.push(`claim:${input.personaId}`);
      const participantId = input.personaId === 'persona_a' ? 'participant_a' : 'participant_z';
      if (input.personaId === 'persona_z' && zuluAttempts++ === 0) return null;
      return claimFor(input.personaId, participantId);
    });
    releaseMock.mockImplementation(async (input: { personaId: string }) => {
      order.push(`release:${input.personaId}`);
    });
    updateReferencesMock.mockImplementation(async (input: { personaId: string }) => {
      order.push(`attach:${input.personaId}`);
    });
    const onWaiting = jest.fn();

    await expect(reserveMeetingPersonas(meeting(), { onWaiting })).resolves.toHaveLength(2);

    expect(order).toEqual([
      'claim:persona_a',
      'claim:persona_z',
      'release:persona_a',
      'claim:persona_a',
      'claim:persona_z',
      'attach:persona_a',
      'attach:persona_z',
    ]);
    expect(onWaiting.mock.calls).toEqual([['participant_z']]);
  });

  it('renews every lease for the full heartbeat lifetime and stops cleanly', async () => {
    jest.useFakeTimers();
    try {
      const abortController = new AbortController();
      const heartbeat = startMeetingPersonaHeartbeat(
        [reservation('persona_a'), reservation('persona_z')],
        abortController.signal,
      );

      await jest.advanceTimersByTimeAsync(5_000);
      await jest.advanceTimersByTimeAsync(5_000);
      expect(renewMock).toHaveBeenCalledTimes(4);
      expect(heartbeat.lost('participant_a')).toBe(false);

      await heartbeat.stop();
      await jest.advanceTimersByTimeAsync(15_000);
      expect(renewMock).toHaveBeenCalledTimes(4);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the meeting going when a renewal fails for a moment', async () => {
    jest.useFakeTimers();
    try {
      const abortController = new AbortController();
      const heartbeat = startMeetingPersonaHeartbeat([reservation()], abortController.signal);
      renewMock.mockRejectedValueOnce(Object.assign(new Error('file is busy'), { code: 'EBUSY' }));

      await jest.advanceTimersByTimeAsync(MEETING_PERSONA_LEASE_TTL_MS + 10_000);

      expect(renewMock).toHaveBeenCalledTimes(8);
      expect(heartbeat.lost('participant_a')).toBe(false);
      expect(abortController.signal.aborted).toBe(false);
      await heartbeat.stop();
    } finally {
      jest.useRealTimers();
    }
  });

  it('counts a reservation from the moment the renewal saved it, however long that took', async () => {
    jest.useFakeTimers();
    try {
      const abortController = new AbortController();
      const heartbeat = startMeetingPersonaHeartbeat([reservation()], abortController.signal);
      let save!: () => void;
      renewMock.mockReturnValueOnce(new Promise(resolve => { save = () => resolve(renewed()); }))
        .mockRejectedValue(Object.assign(new Error('file is busy'), { code: 'EBUSY' }));

      await jest.advanceTimersByTimeAsync(25_000);
      save();
      await jest.advanceTimersByTimeAsync(MEETING_PERSONA_LEASE_TTL_MS - 1);
      expect(heartbeat.lost('participant_a')).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      expect(heartbeat.lost('participant_a')).toBe(true);
      await heartbeat.stop();
    } finally {
      jest.useRealTimers();
    }
  });

  it('neither goes on nor waits without end when a renewal never answers', async () => {
    jest.useFakeTimers();
    const elapsed = jest.spyOn(performance, 'now').mockImplementation(() => Date.now());
    try {
      const abortController = new AbortController();
      const heartbeat = startMeetingPersonaHeartbeat([reservation()], abortController.signal);
      renewMock.mockReturnValue(new Promise(() => undefined));

      await jest.advanceTimersByTimeAsync(10_000);
      expect(heartbeat.lost('participant_a')).toBe(false);
      const stopped = heartbeat.stop();
      await jest.advanceTimersByTimeAsync(MEETING_PERSONA_LEASE_TTL_MS);
      await stopped;
      expect(heartbeat.lost('participant_a')).toBe(true);
      expect(heartbeat.authorityFor('participant_a')!.signal!.aborted).toBe(true);
    } finally {
      elapsed.mockRestore();
      jest.useRealTimers();
    }
  });

  it('ends the work of an agent whose reservation cannot be renewed and has run out', async () => {
    jest.useFakeTimers();
    try {
      const abortController = new AbortController();
      const heartbeat = startMeetingPersonaHeartbeat([reservation()], abortController.signal);
      const failure = Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      renewMock.mockRejectedValue(failure);

      await jest.advanceTimersByTimeAsync(MEETING_PERSONA_LEASE_TTL_MS - 1);
      expect(heartbeat.lost('participant_a')).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      expect(heartbeat.lost('participant_a')).toBe(true);
      expect(heartbeat.authorityFor('participant_a')!.signal!.reason).toBe(failure);
      await heartbeat.stop();
    } finally {
      jest.useRealTimers();
    }
  });

  it('ends only the work of an agent that was taken away, at the next renewal', async () => {
    jest.useFakeTimers();
    try {
      const abortController = new AbortController();
      const heartbeat = startMeetingPersonaHeartbeat([reservation('persona_a'), reservation('persona_z')], abortController.signal);
      const failure = new PersonaLeaseLostError('persona_z', 'taken over');
      renewMock.mockImplementation(async ({ personaId }: { personaId: string }) => {
        if (personaId === 'persona_z') throw failure;
        return renewed();
      });

      await jest.advanceTimersByTimeAsync(5_000);
      expect([heartbeat.lost('participant_a'), heartbeat.lost('participant_z')]).toEqual([false, true]);
      expect(heartbeat.authorityFor('participant_z')!.signal!.reason).toBe(failure);
      expect(heartbeat.authorityFor('participant_a')!.signal!.aborted).toBe(false);
      expect(abortController.signal.aborted).toBe(false);
      await heartbeat.stop();
    } finally {
      jest.useRealTimers();
    }
  });

  it('holds one that left no longer, and the others as before', async () => {
    jest.useFakeTimers();
    try {
      const heartbeat = startMeetingPersonaHeartbeat([reservation('persona_a'), reservation('persona_z')], new AbortController().signal);
      renewMock.mockImplementation(async () => renewed());
      await heartbeat.letGo('participant_z');
      renewMock.mockClear();

      await jest.advanceTimersByTimeAsync(5_000);
      expect(renewMock.mock.calls.map(([{ personaId }]) => personaId)).toEqual(['persona_a']);
      await heartbeat.stop();
    } finally {
      jest.useRealTimers();
    }
  });

  it('asks anew for an agent that came back, because the work from before is over', async () => {
    claimMock.mockImplementation(async (input: { personaId: string }) => claimFor(input.personaId, 'participant_a'));
    const [, ada] = meeting().participants;
    const asked = async (cameBackSeq?: number) => {
      routeMock.mockClear();
      await reserveMeetingPersonas({ ...meeting(), participants: [{ ...ada, cameBackSeq }] }, { attemptId: 'attempt' });
      return routeMock.mock.calls[0][0].idempotencyKey;
    };

    expect(new Set([await asked(), await asked(7), await asked(12)]).size).toBe(3);
    expect(await asked(7)).toBe(await asked(7));
  });

  it('gives a harmless failure to the caller and leaves the meeting alone', async () => {
    const abortController = new AbortController();
    const heartbeat = startMeetingPersonaHeartbeat([reservation()], abortController.signal);
    const authority = heartbeat.authorityFor('participant_a')!;

    assertLeaseMock.mockRejectedValueOnce(Object.assign(new Error('file is busy'), { code: 'EBUSY' }));
    await expect(authority.assertCurrent()).rejects.toThrow('file is busy');
    await expect(authority.commitWhileCurrent!(async () => { throw new Error('the tool refused its input'); }))
      .rejects.toThrow('the tool refused its input');
    await expect(authority.commitWhileCurrent!(async () => {
      throw new PersonaRuntimeNotFoundError('Persona', 'somebody_else');
    })).rejects.toThrow('"somebody_else" not found');

    expect(heartbeat.lost('participant_a')).toBe(false);
    expect(abortController.signal.aborted).toBe(false);
    await expect(authority.assertCurrent()).resolves.toBeUndefined();
    await expect(authority.commitWhileCurrent!(async () => 'saved')).resolves.toBe('saved');
    await heartbeat.stop();
  });

  it.each([
    ['its lease was taken over', () => new PersonaLeaseLostError('persona_a', 'stale fence')],
    ['the Persona cannot work', () => new PersonaRuntimeUnavailableError('persona_a', 'stale fence')],
    ['its saved state is damaged', () => new PersonaRuntimeCorruptionError('persona_a', 'stale fence')],
    ['the Persona was deleted', () => new PersonaRuntimeNotFoundError('Persona', 'persona_a')],
  ])('ends the work of the agent, not the meeting, when a check finds that %s', async (_reason, lost) => {
    const failure = lost();
    assertLeaseMock.mockRejectedValue(failure);
    const abortController = new AbortController();
    const heartbeat = startMeetingPersonaHeartbeat([reservation()], abortController.signal);

    await expect(heartbeat.authorityFor('participant_a')!.assertCurrent())
      .rejects.toBe(failure);
    expect(heartbeat.lost('participant_a')).toBe(true);
    expect(abortController.signal.aborted).toBe(false);
    expect(heartbeat.authorityFor('participant_a')!.signal!.reason).toBe(failure);
    await heartbeat.stop();
  });

  it('holds the Persona lease across authoritative writes and exposes the required signal', async () => {
    const abortController = new AbortController();
    const ownedReservation = reservation();
    const heartbeat = startMeetingPersonaHeartbeat([ownedReservation], abortController.signal);
    const authority = heartbeat.authorityFor('participant_a')!;
    const task = jest.fn().mockResolvedValue('committed');

    await expect(authority.commitWhileCurrent!(task)).resolves.toBe('committed');

    expect(authority.signal!.aborted).toBe(false);
    abortController.abort();
    expect(authority.signal!.aborted).toBe(true);
    expect(commitLeaseMock).toHaveBeenCalledWith(ownedReservation.fence, task);
    await heartbeat.stop();
  });

  it.each(['completed', 'cancelled', 'error'] as const)(
    'closes Activities as %s and wakes each Persona queue',
    async (status) => {
      const reservations = [reservation('persona_a'), reservation('persona_z')];
      await completeMeetingPersonaReservations(
        reservations,
        status,
        status === 'error' ? 'meeting failed' : undefined,
      );

      expect(completeActivityMock).toHaveBeenCalledTimes(2);
      expect(completeActivityMock).toHaveBeenCalledWith(expect.objectContaining({
        personaId: 'persona_a',
        status,
        outcomeRef: 'meeting:meeting_reservation',
        ...(status === 'error' ? { error: 'meeting failed' } : {}),
      }));
      expect(pumpMock.mock.calls.map(([personaId]) => personaId).sort())
        .toEqual(['persona_a', 'persona_z']);
    },
  );
});
