'use client';

import { useState } from 'react';
import { Alert } from '@mui/material';
import { QuietButton, Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { UltrateamViewMember } from '@/shared/types/ultrateam';
import { chatPath, defaultOpenWindow, reserveWindow } from '../Fleet/openMachine';
import { openOnMachine } from './api';
import type { TeamMachines } from './useTeam';
import { reasonOf } from '@/frontend/utils/request';

export const machineOf = (member: UltrateamViewMember, { list, teamMachineName }: TeamMachines): string =>
  member.machineId ? list.find((machine) => machine.machineId === member.machineId)?.name ?? member.machineId : teamMachineName;

/** A member's chat lives where its turns run. One on another machine opens there, never as a missing chat here. */
export default function OpenMemberChat({ member, machines }: { member: UltrateamViewMember; machines: TeamMachines }) {
  const { t } = useI18n();
  const [problem, setProblem] = useState<string | null>(null);
  const [isOpening, setIsOpening] = useState(false);
  if (member.outside) return null;
  const { place, thisMachineId } = machines;
  const host = member.machineId ?? place.machineId;
  const path = chatPath(member.childConversationId, member.machineId ? undefined : place.workspace);
  if (!host || host === thisMachineId) return <QuietButton size="small" href={path}>{t('ultrateam.member.openChat')}</QuietButton>;

  const machine = machineOf(member, machines);
  const open = async () => {
    setProblem(null);
    setIsOpening(true);
    const popup = reserveWindow();
    try {
      defaultOpenWindow(await openOnMachine(host, path), popup);
    } catch (error) {
      popup?.close();
      setProblem(reasonOf(error));
    } finally { setIsOpening(false); }
  };
  return (
    <>
      <QuietButton size="small" disabled={isOpening} onClick={() => { void open(); }}>{t('ultrateam.member.openChatThere', { machine })}</QuietButton>
      {problem && <Alert severity="error" sx={{ width: '100%' }} onClose={() => setProblem(null)}><Reason says={t('ultrateam.member.openChatFailed', { machine })}>{problem}</Reason></Alert>}
    </>
  );
}
