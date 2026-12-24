'use client';

import { useEffect } from 'react';
import { EmptyState, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { createLogger } from '@/utils/logger';

const log = createLogger('app/models/error');

export default function ModelsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const { t } = useI18n();
  useEffect(() => {
    log.error('Error in models page:', { error: error.message, digest: error.digest });
  }, [error]);
  return (
    <EmptyState
      title={t('models.error.title')}
      description={error.message || t('models.error.description')}
      action={<QuietButton onClick={reset}>{t('common.tryAgain')}</QuietButton>}
    />
  );
}
