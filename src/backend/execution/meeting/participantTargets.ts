import { theOneMeant } from '@/shared/apiNames';
import { modelsMeantBy } from '@/shared/types/model/apiName';
import type { CreateMeetingParticipantInput, MeetingParticipant, MeetingRecord } from '@/shared/types/meeting';
import type { Model } from '@/shared/types/model';
import type { Member } from '@/shared/utils/meetingPlan';
import { fleetMachineOf, isFleetModel } from '@/shared/fleetModels';
import { isA2AModel } from '@/shared/a2aModels';
import { a2aModelFor, A2APeerNotFoundError, getStoredA2APeer } from '@/backend/services/a2a/peers';
import { getPersona, getPersonaDeletionTombstone } from '@/backend/services/enduringAgents/store';
import { isFleetError } from '@/backend/services/fleet/errors';
import { getLink, linkName } from '@/backend/services/fleet/links';
import { fleetModelFor } from '@/backend/services/fleet/use';
import { flowService } from '@/backend/services/flow';
import { sanitizeMeetingForApi } from '@/backend/services/meetings/store';
import { modelService } from '@/backend/services/model';
import { assertMayReachAnotherMachine, MeetingActionError, MeetingInputError } from './meetingAccess';

/** The saved model a seat runs, and where it runs when that is another machine or an outside agent. */
export type ParticipantModel = Pick<MeetingParticipant, 'modelId' | 'fleet' | 'a2a'>;

async function modelSeat(model: Model): Promise<ParticipantModel> {
  if (isA2AModel(model) && model.a2a) {
    assertMayReachAnotherMachine();
    const peer = await getStoredA2APeer(model.a2a.peerId);
    return { modelId: model.id, a2a: { ...model.a2a, ...(peer ? { peerName: peer.name } : {}) } };
  }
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
 * Checks a seat that is a model, a model or agent of a linked machine, or an outside agent, and answers the saved
 * model it runs. A pick from a linked machine becomes a Fleet model here, as "Use here" makes one.
 */
export async function resolveParticipantModel(participant: CreateMeetingParticipantInput): Promise<ParticipantModel | undefined> {
  if (participant.fleet) {
    assertMayReachAnotherMachine();
    return fleetSeat(participant.fleet);
  }
  if (participant.a2a) {
    assertMayReachAnotherMachine();
    return modelSeat(await a2aModelFor(participant.a2a.peerId, participant.a2a.skillId?.trim()).catch((error) => {
      throw error instanceof A2APeerNotFoundError ? new MeetingInputError(error.message) : error;
    }));
  }
  const wanted = participant.modelId?.trim();
  if (!wanted) return undefined;
  const model = theOneMeant(wanted, modelsMeantBy(wanted, await modelService.loadModels()));
  if (!model) throw new MeetingInputError(`Participant model ${wanted} was not found.`);
  return modelSeat(model);
}

/** Whether the AI or the agent of a seat was deleted. */
export async function isDeleted({ modelId, flowId, personaId }: Member): Promise<boolean> {
  if (personaId) return !await getPersona(personaId) || Boolean(await getPersonaDeletionTombstone(personaId));
  if (flowId) return !await flowService.getFlow(flowId);
  return Boolean(modelId) && !modelsMeantBy(modelId!, await modelService.loadModels()).length;
}

/** The chat under which the chats of those who take part stand. */
export const chatAbove = ({ id, mode, origin }: Pick<MeetingRecord, 'id' | 'mode' | 'origin'>): string =>
  mode === 'consult' && origin ? origin.conversationId : id;

/** The meeting as the API shows it, with the name each linked machine and outside agent has here now, and the pictures. */
export async function meetingForApi(meeting: MeetingRecord): Promise<MeetingRecord> {
  const visible = sanitizeMeetingForApi(meeting);
  await Promise.all(visible.participants.map(async (participant) => {
    const { fleet, a2a, personaId } = participant;
    const persona = personaId ? await getPersona(personaId).catch(() => null) : null;
    if (persona?.presentation?.avatarUrl) participant.picture = persona.presentation.avatarUrl;
    const link = fleet && await getLink(fleet.machineId).catch(() => null);
    if (link) fleet.machineName = linkName(link);
    const peer = a2a && await getStoredA2APeer(a2a.peerId).catch(() => null);
    if (peer) a2a.peerName = peer.name;
  }));
  return visible;
}
