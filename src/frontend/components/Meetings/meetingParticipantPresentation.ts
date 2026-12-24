import type { Translator } from '@/frontend/i18n/core';

interface MeetingParticipantTarget {
  personaId?: string;
  personaArchived?: true;
  behaviorSlotKey?: string;
  behaviorName?: string;
  modelId?: string;
  fleet?: { machineId: string; machineName?: string; target: string; targetKind: 'agent' | 'model' };
  a2a?: { peerId: string; peerName?: string; skillId?: string };
}

export function friendlyBehaviorName(slotKey: string): string {
  return slotKey
    .replaceAll('_', ' ')
    .replaceAll('-', ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function meetingParticipantSourceLabel(
  participant: MeetingParticipantTarget,
  t: Translator,
): string {
  if (participant.personaId || participant.personaArchived) {
    if (participant.behaviorSlotKey && participant.behaviorSlotKey !== 'primary') {
      return t('meetings.participant.personaBehavior', {
        behavior: participant.behaviorName
          || friendlyBehaviorName(participant.behaviorSlotKey),
      });
    }
    return participant.personaArchived
      ? t('meetings.participant.formerPersona')
      : t('meetings.participant.personaMainRole');
  }
  if (participant.fleet) {
    return t('meetings.participant.fleet', {
      machine: participant.fleet.machineName || participant.fleet.machineId,
    });
  }
  if (participant.a2a) {
    return t('meetings.participant.a2a', {
      peer: participant.a2a.peerName || participant.a2a.peerId,
    });
  }
  if (participant.modelId) {
    return t('meetings.participant.model');
  }
  return t('meetings.participant.flow');
}
