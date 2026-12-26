"use client";

import { MainButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useAccountRequest, NoticeAlert } from '@/frontend/components/Settings/accounts/useAccountRequest';

/** Signs out, so that somebody else can sign in at the same place. */
export default function SignInAsSomebodyElse({ onSignedOut }: { onSignedOut: () => void }) {
  const { t } = useI18n();
  const { busy, notice, send } = useAccountRequest();
  const signOut = async () => { if ((await send('/api/accounts/session', 'DELETE'))?.ok) onSignedOut(); };
  return (
    <>
      <MainButton loading={busy} onClick={() => void signOut()}>{t('shell.bootstrap.otherPerson')}</MainButton>
      <NoticeAlert notice={notice} />
    </>
  );
}
