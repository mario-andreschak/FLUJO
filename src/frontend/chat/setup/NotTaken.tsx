import { Alert } from '@mui/material';
import FleetProblemAlert from '@/frontend/components/Fleet/FleetProblemAlert';
import { Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetProblem } from '@/shared/types/fleet';

/** Why an AI of another machine could not be used here. */
export function NotTaken({ problem, failed }: { problem?: FleetProblem; failed?: string }) {
  const { t } = useI18n();
  return (
    <>
      {problem && <FleetProblemAlert problem={problem} dense />}
      {failed !== undefined && <Alert severity="error"><Reason says={t('chat.remote.failed')}>{failed}</Reason></Alert>}
    </>
  );
}
