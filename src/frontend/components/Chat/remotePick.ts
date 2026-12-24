import type { A2APeerView } from '@/shared/types/a2a';
import type { FleetDirectoryEntry } from '@/shared/types/fleet';
import type { CreateMeetingParticipantInput } from '@/shared/types/meeting';
import type { Model } from '@/shared/types/model';
import { asFleetModel, fleetModelName } from '@/shared/fleetModels';

/** A model or agent outside this FLUJO, as a meeting or a second opinion takes it. */
export interface RemotePick {
  /** The same for the same choice, also when the Models tab offers it. */
  key: string;
  name: string;
  /** Shown until the server answers with the machine's current name; never sent. */
  machineName?: string;
  input: Pick<CreateMeetingParticipantInput, 'modelId' | 'fleet' | 'a2a'>;
}

export const modelPickKey = (modelId: string) => `model:${modelId}`;

/** The models "Use here" saved for one machine. */
export function savedModelsOf(models: readonly Model[], machineId: string): Model[] {
  return models.map(asFleetModel).filter((model) => model.fleet?.machineId === machineId);
}

export function modelLabel(model: Pick<Model, 'displayName' | 'name'>): string {
  return model.displayName?.trim() || model.name;
}

export function savedModelPick(model: Model): RemotePick {
  return { key: modelPickKey(model.id), name: modelLabel(model), input: { modelId: model.id } };
}

/** A machine's offer: the saved model when "Use here" already made one, else the offer itself. */
export function fleetPick(
  machine: Pick<FleetDirectoryEntry, 'machineId' | 'name'>,
  offer: { name: string; callAs: string; kind: 'agent' | 'model' },
  models: readonly Model[],
): RemotePick {
  const saved = savedModelsOf(models, machine.machineId).find((model) => model.fleet?.callAs === offer.callAs);
  if (saved) return savedModelPick(saved);
  return {
    key: `fleet:${machine.machineId}:${offer.callAs}`,
    name: fleetModelName(offer.name, machine.name),
    machineName: machine.name,
    input: { fleet: { machineId: machine.machineId, target: offer.callAs, targetKind: offer.kind } },
  };
}

/** An outside agent as a whole, which finds out itself what is wanted, or only the one skill of it that was picked. */
export function a2aPick(peer: Pick<A2APeerView, 'id' | 'name' | 'card' | 'localModelId'>, skillId?: string): RemotePick {
  if (!skillId && peer.localModelId) return { key: modelPickKey(peer.localModelId), name: peer.name, input: { modelId: peer.localModelId } };
  const skill = peer.card.skills.find((candidate) => candidate.id === skillId);
  return {
    key: `a2a:${peer.id}:${skillId ?? ''}`,
    name: skill ? `${peer.name} · ${skill.name}` : peer.name,
    input: { a2a: { peerId: peer.id, peerName: peer.name, ...(skillId ? { skillId } : {}) } },
  };
}

/** The key a participant already in a list would have as a pick, so the picker shows it as chosen. */
export function pickKeyOf(input: RemotePick['input']): string | null {
  if (input.modelId) return modelPickKey(input.modelId);
  if (input.fleet) return `fleet:${input.fleet.machineId}:${input.fleet.target}`;
  return input.a2a ? `a2a:${input.a2a.peerId}:${input.a2a.skillId ?? ''}` : null;
}

/** What a new meeting is asked for: one target, without the names and ids the server fills in itself. */
export function pickRequest({ modelId, fleet, a2a }: RemotePick['input']): RemotePick['input'] {
  if (fleet) return { fleet: { machineId: fleet.machineId, target: fleet.target, targetKind: fleet.targetKind } };
  if (a2a) return { a2a: { peerId: a2a.peerId, ...(a2a.skillId ? { skillId: a2a.skillId } : {}) } };
  return modelId ? { modelId } : {};
}
