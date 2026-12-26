'use client';

import omit from 'lodash/omit';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { SetupChange, SetupInHand } from './useSetup';

export const newestVersion = ({ answerer }: SetupInHand['setup']): SetupChange =>
  ({ answerer: omit(answerer, 'version'), newerVersion: undefined });

/** The agent of this chat was changed since it answered. */
export function VersionNote({ className, inHand: { setup, change } }: { className?: string; inHand: Pick<SetupInHand, 'setup' | 'change'> }) {
  const { t } = useI18n();
  if (!setup.newerVersion && !setup.newestNext) return null;
  return (
    <p className={className} role="status">
      {t(setup.newerVersion ? 'chat.setup.newerVersion' : 'agentBuild.newestNext')}
      {setup.newerVersion && <QuietButton onClick={() => void change(newestVersion(setup))}>{t('chat.setup.useNewerVersion')}</QuietButton>}
    </p>
  );
}
