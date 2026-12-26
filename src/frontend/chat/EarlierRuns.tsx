'use client';

import { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import LastRuns from '@/frontend/components/automations/page/LastRuns';
import { useAutomationNames } from '@/frontend/components/automations/page/useAutomationNames';
import { useRunNow } from '@/frontend/components/automations/page/useRunNow';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { ItemRow, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { plannedExecutionsService, type PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import { serverNow } from '@/frontend/services/serverClock';
import { dayAndTime, sentence } from '@/frontend/utils/automationText';
import { chatTimeOf } from '@/shared/types/chatPage';
import { useChatActions } from './store/react';

const PAGE = 20;
const readAutomations = () => plannedExecutionsService.list({ throwOnError: true });

type Automations = Awaited<ReturnType<typeof readAutomations>>;

function Runs({ entry, all, lastRun, onAsked }: { entry: PlannedExecutionListEntry; all: Automations; lastRun: string; onAsked: () => void }) {
  const { names } = useAutomationNames(all.executions, all.timezone);
  const { run, notStarted } = useRunNow(entry.execution.id, hasStarted => { if (hasStarted) onAsked(); });
  return (
    <>
      {notStarted}
      <LastRuns execution={entry.execution} now={entry.now ?? []} lastRunId={lastRun} at={serverNow()} names={names} onRunAgain={again => void run(again)} onRunNow={() => void run()} />
    </>
  );
}

/** Its runs went away with the automation, but the chats they made are still there. */
function ChatsOfDeleted({ automation, onOpen }: { automation: string; onOpen: (chatId: string) => void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { chatsOf } = useChatActions();
  const [count, setCount] = useState(PAGE);
  const chats = useReading(automation, () => chatsOf(automation));
  return (
    <Stack spacing={1}>
      <Typography>{t('chat.automation.gone')}</Typography>
      <Loaded from={chats} failed={t('chat.automation.notRead')}>
        {rows => (
          <>
            {rows.slice(0, count).map(row => (
              <ItemRow
                key={row.id}
                primary={sentence(dayAndTime(new Date(chatTimeOf(row)).toISOString(), serverNow(), i18n))}
                secondary={row.automation?.answer}
                onSelect={() => onOpen(row.id)}
              />
            ))}
            {rows.length > count && <QuietButton onClick={() => setCount(count + PAGE)}>{t('automations.run.more')}</QuietButton>}
          </>
        )}
      </Loaded>
    </Stack>
  );
}

/** The runs of the automation that wrote a chat, each with its answer. */
export default function EarlierRuns({ automation, lastRun, onAsked, onOpen }: {
  automation: string;
  lastRun: string;
  onAsked: () => void;
  onOpen: (chatId: string) => void;
}) {
  const { t } = useI18n();
  const automations = useReading('automations', readAutomations, ['automations']);
  return (
    <Loaded from={automations} failed={t('automations.page.notRead')}>
      {all => {
        const entry = all.executions.find(({ execution }) => execution.id === automation);
        return entry
          ? <Runs entry={entry} all={all} lastRun={lastRun} onAsked={onAsked} />
          : <ChatsOfDeleted automation={automation} onOpen={onOpen} />;
      }}
    </Loaded>
  );
}
