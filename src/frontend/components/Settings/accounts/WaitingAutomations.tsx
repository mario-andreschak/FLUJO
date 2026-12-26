import { Alert } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { NoticeAlert, useAccountRequest } from './useAccountRequest';

interface Waiting {
  waiting: number;
  canTakeOver: number;
}

/** What stands still because a person may not run things here any more, and a way to let it go on. */
export default function WaitingAutomations({ person }: { person: { id: string; name: string } }) {
  const { t, tp } = useI18n();
  const { busy, notice, setNotice, send } = useAccountRequest();
  const url = `/api/accounts/automations?userId=${encodeURIComponent(person.id)}`;
  const { value, readAgain } = useReading<Waiting>(url);
  const takeOver = async () => {
    const answer = await send('/api/accounts/automations', 'POST', { userId: person.id });
    if (!answer?.ok) return;
    setNotice({ severity: 'success', text: tp('settings.users.automations.taken', Number(answer.body.takenOver)) });
    void readAgain();
  };
  return (
    <>
      {!!value?.waiting && (
        <Alert severity="warning" action={!!value.canTakeOver && <QuietButton size="small" disabled={busy} onClick={() => void takeOver()}>{t('settings.users.automations.takeOver')}</QuietButton>}>
          {tp('settings.users.automations.wait', value.waiting, { name: person.name })}
        </Alert>
      )}
      <NoticeAlert notice={notice} />
    </>
  );
}
