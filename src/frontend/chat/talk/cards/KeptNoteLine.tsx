'use client';

import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { personasService } from '@/frontend/services/personas';
import { useDoing } from '../useDoing';
import { AskCard } from './Card';

/** The person asked an agent with memory to remember something: what it remembers since then, and the way to take it back. */
export function KeptNoteLine({ personaId, noteId }: { personaId: string; noteId: string }) {
  const { t } = useI18n();
  const { value: note, show } = useReading(`note ${personaId}/${noteId}`, () => personasService.memory(personaId, noteId), ['personas']);
  const { isBusy, problem, run } = useDoing();
  if (!note) return null;
  const isKept = note.status === 'active';
  const [before] = note.supersedes ?? [];
  const undo = () => (before ? personasService.restoreMemory(personaId, before) : personasService.forgetMemory(personaId, noteId));
  const change = () => run(async () => {
    await (isKept ? undo() : personasService.restoreMemory(personaId, noteId));
    return personasService.memory(personaId, noteId);
  }, show);
  return (
    <AskCard
      tone="quiet"
      title={t(isKept ? 'chat.card.remembered' : 'chat.card.notRemembered', { text: note.content })}
      problem={problem}
      buttons={<QuietButton size="small" disabled={isBusy} onClick={() => void change()}>{t(isKept ? 'ui.undo' : 'ui.bringBack')}</QuietButton>}
    />
  );
}
