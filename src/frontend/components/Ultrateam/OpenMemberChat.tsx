'use client';

import { useState } from 'react';
import { Alert } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { UltrateamViewMember } from '@/shared/types/ultrateam';
import { chatPath, openOnMachine } from './api';
import { errorText } from './teamText';
import type { TeamMachines } from './useTeam';

export const machineOf = (member: UltrateamViewMember, { list, teamMachineName }: TeamMachines): string =>
  member.machineId ? list.find((machine) => machine.machineId === member.machineId)?.name ?? member.machineId : teamMachineName;

/** A member's chat lives where its turns run. One on another machine opens there, never as a missing chat here. */
export default function OpenMemberChat({ member, machines }: { member: UltrateamViewMember; machines: TeamMachines }) {
  const { t } = useI18n();
  const [problem, setProblem] = useState<string | null>(null);
  const [isOpening, setIsOpening] = useState(false);
  const { place, thisMachineId } = machines;
  const host = member.machineId ?? place.machineId;
  const path = chatPath(member.childConversationId, member.machineId ? undefined : place.workspace);
  if (!host || host === thisMachineId) return <QuietButton size="small" href={path}>{t('ultrateam.member.openChat')}</QuietButton>;

  const machine = machineOf(member, machines);
  const open = async () => {
    setProblem(null);
    setIsOpening(true);
    const popup = window.open('about:blank', '_blank');
    try {
      const url = await openOnMachine(host, path);
      if (popup && !popup.closed) { popup.opener = null; popup.location.href = url; } else window.open(url, '_blank', 'noopener');
    } catch (error) {
      popup?.close();
      setProblem(t('ultrateam.member.openChatFailed', { machine, error: errorText(error) }));
    } finally { setIsOpening(false); }
  };
  return (
    <>
      <QuietButton size="small" disabled={isOpening} onClick={() => { void open(); }}>{t('ultrateam.member.openChatThere', { machine })}</QuietButton>
      {problem && <Alert severity="error" sx={{ width: '100%' }} onClose={() => setProblem(null)}>{problem}</Alert>}
    </>
  );
}
