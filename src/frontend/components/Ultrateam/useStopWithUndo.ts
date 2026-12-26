import { useState } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { UltrateamView } from '@/shared/types/ultrateam';
import type { Act } from './useTeam';

/** Takes a Stop back: the team goes on, or is paused again when it was. */
async function undoStop(act: Act, before: UltrateamView['status']): Promise<void> {
  if (await act({ action: 'resume' }) && before === 'paused') await act({ action: 'pause' });
}

/** Stops the team at once. Until the offer goes away, or with “Go on” also later, it takes up its work again. */
export function useStopWithUndo(team: UltrateamView | null, act: Act) {
  const { t } = useI18n();
  const [stopped, setStopped] = useState<{ id: string; name: string; before: UltrateamView['status'] }>();
  const stop = async () => {
    if (!team || !await act({ action: 'stop' })) return;
    setStopped({ id: `${team.teamId}-${Date.now()}`, name: team.title ?? team.goal.split('\n')[0], before: team.status });
  };
  const dismiss = () => setStopped(undefined);
  const offers = stopped && team && team.status !== 'working' ? [{
    id: stopped.id,
    name: stopped.name,
    message: t('fleet.swarm.stoppedNotice'),
    onUndo: () => { dismiss(); void undoStop(act, stopped.before); },
  }] : [];
  return { stop, offers, dismiss };
}
