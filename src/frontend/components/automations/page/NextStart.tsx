'use client';

import { useState } from 'react';
import { Stack } from '@mui/material';
import { Field, MainButton, MoreMenu, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { serverNow } from '@/frontend/services/serverClock';
import { dayAndTime } from '@/frontend/utils/automationText';
import { restsUntilLater, rightAfter, type PlannedExecution } from '@/shared/types/plannedExecution';

/** Nothing starts before this time. Without a time it goes on. */
export type Pause = (execution: PlannedExecution, until?: string) => void;

const twoDigits = (value: number) => String(value).padStart(2, '0');

/** Tomorrow morning, as a field for day and time wants it. */
function tomorrowMorning(): string {
  const day = new Date(serverNow());
  day.setDate(day.getDate() + 1);
  return `${day.getFullYear()}-${twoDigits(day.getMonth() + 1)}-${twoDigits(day.getDate())}T08:00`;
}

function PauseSheet({ onPause, onClose }: { onPause: (until: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const [until, setUntil] = useState(tomorrowMorning);
  const at = Date.parse(until);
  const isOver = Number.isNaN(at) || at <= serverNow();
  return (
    <Stack component="form" spacing={2.5} onSubmit={event => { event.preventDefault(); onPause(new Date(at).toISOString()); onClose(); }}>
      <Field
        type="datetime-local"
        label={t('automations.pause.when')}
        help={t('automations.pause.help')}
        error={until && isOver ? t('automations.pause.over') : undefined}
        value={until}
        onChange={({ target }) => setUntil(target.value)}
      />
      <MainButton type="submit" disabled={isOver} sx={{ alignSelf: 'flex-start' }}>{t('automations.pause.do')}</MainButton>
    </Stack>
  );
}

/** What can be done with the next start, beside the words that say when it is. */
export default function NextStart({ execution, start, text, onPause }: {
  execution: PlannedExecution;
  /** Missing when no time starts it. */
  start?: string | null;
  /** Stands on the button. */
  text?: string;
  onPause: Pause;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const [isChoosing, setIsChoosing] = useState(false);
  const rests = restsUntilLater(execution, serverNow());
  if (!execution.enabled) return null;
  return (
    <>
      <MoreMenu
        label={t('automations.pause.menu', { name: execution.name })}
        text={text}
        items={[
          ...(rests ? [{ key: 'go-on', label: t('automations.pause.goOn'), onSelect: () => onPause(execution) }] : []),
          ...(start && execution.trigger.type === 'schedule'
            ? [{ key: 'skip', label: t('automations.pause.skip', { when: dayAndTime(start, serverNow(), i18n) }), onSelect: () => onPause(execution, rightAfter(start)) }]
            : []),
          { key: 'pause', label: t('automations.pause.until'), onSelect: () => setIsChoosing(true) },
        ]}
      />
      <Sheet open={isChoosing} title={t('automations.pause.title', { name: execution.name })} onClose={() => setIsChoosing(false)}>
        {isChoosing && <PauseSheet onPause={until => onPause(execution, until)} onClose={() => setIsChoosing(false)} />}
      </Sheet>
    </>
  );
}
