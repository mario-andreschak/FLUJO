import type { CreateMeetingParticipantInput, MeetingParticipant, MeetingRecord } from '@/shared/types/meeting';
import type { Model } from '@/shared/types/model';
import { fleetMachineOf, isFleetModel } from '@/shared/fleetModels';
import { getA2APeer } from '@/backend/services/a2a';
import { isFleetError } from '@/backend/services/fleet/errors';
import { getLink, linkName } from '@/backend/services/fleet/links';
import { fleetModelFor } from '@/backend/services/fleet/use';
import { sanitizeMeetingForApi } from '@/backend/services/meetings/store';
import { modelService } from '@/backend/services/model';
import { assertMayReachAnotherMachine, MeetingActionError } from './meetingAccess';

/** The saved model a seat runs, and for a model of another machine where it runs. */
export type ParticipantModel = Pick<MeetingParticipant, 'modelId' | 'fleet'>;

async function modelSeat(model: Model): Promise<ParticipantModel> {
  const machineId = isFleetModel(model) ? fleetMachineOf(model) : null;
  if (!machineId) return { modelId: model.id };
  assertMayReachAnotherMachine();
  const link = await getLink(machineId);
  return {
    modelId: model.id,
    fleet: {
      machineId,
      ...(link ? { machineName: linkName(link) } : {}),
      target: model.fleet?.callAs ?? model.name,
      targetKind: model.fleet?.kind ?? 'model',
    },
  };
}

async function fleetSeat(wanted: NonNullable<CreateMeetingParticipantInput['fleet']>): Promise<ParticipantModel> {
  try {
    return await modelSeat(await fleetModelFor(wanted.machineId, { kind: wanted.targetKind, id: wanted.target }));
  } catch (error) {
    if (!isFleetError(error)) throw error;
    const { message, action } = error.problem;
    throw new MeetingActionError(action ? `${message} ${action}` : message, error.status);
  }
}

/**
 * Checks a seat that is a model, a model or agent of a linked machine, or an A2A agent, and answers the saved model
 * it runs. A pick from a linked machine becomes a Fleet model here, as "Use here" makes one.
 */
export async function resolveParticipantModel(participant: CreateMeetingParticipantInput): Promise<ParticipantModel | undefined> {
  if (participant.fleet) {
    assertMayReachAnotherMachine();
    return fleetSeat(participant.fleet);
  }
  if (participant.a2a) {
    assertMayReachAnotherMachine();
    if (!await getA2APeer(participant.a2a.peerId)) {
      throw new Error(`Participant A2A agent ${participant.a2a.peerId} was not found.`);
    }
    return undefined;
  }
  const wanted = participant.modelId?.trim();
  if (!wanted) return undefined;
  const folded = wanted.toLowerCase();
  const models = await modelService.loadModels();
  const model = models.find((item) => item.id === wanted)
    ?? models.find((item) => item.displayName?.toLowerCase() === folded || item.name?.toLowerCase() === folded);
  if (!model) throw new Error(`Participant model ${wanted} was not found.`);
  return modelSeat(model);
}

/** The meeting as the API shows it, with the name each linked machine has here now. */
export async function meetingForApi(meeting: MeetingRecord): Promise<MeetingRecord> {
  const visible = sanitizeMeetingForApi(meeting);
  await Promise.all(visible.participants.map(async ({ fleet }) => {
    if (!fleet) return;
    const link = await getLink(fleet.machineId).catch(() => null);
    if (link) fleet.machineName = linkName(link);
  }));
  return visible;
}
