'use client';

import { useEffect, useState } from 'react';
import { Alert, Stack, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useIsReached } from '@/frontend/hooks/useIsReached';
import { readWorkspaceUiPreference, writeWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import { QuietButton } from '@/frontend/components/ui';
import type { FleetSecretsView } from '@/shared/types/fleet';
import { MayBeOld } from '@/frontend/components/shared/NotRead';
import { saidBy } from '../problemWords';
import FleetProblemAlert from '../FleetProblemAlert';
import type { FleetOverviewState } from '../useFleetOverview';
import type { MachinesInfoState } from '../useMachinesInfo';
import { clock } from './machineWords';

const BASIC_KEYS_SEEN = 'flujo-ui:fleet:basic-keys-seen';

/**
 * How the keys other machines are reached with are protected, when that is weaker than a key store or does not
 * answer just now. Everything goes on working, so this never stands in the way, and the ordinary case is said once.
 */
function KeysNotice({ secrets, isLinked, onRetry }: { secrets?: FleetSecretsView; isLinked: boolean; onRetry: () => void }) {
  const { t } = useI18n();
  const [wasSeen] = useState(() => readWorkspaceUiPreference(BASIC_KEYS_SEEN, false));
  const isOrdinaryBasic = secrets?.protection === 'basic' && secrets.keyStore !== 'not-answering' && !secrets.problem && isLinked;
  useEffect(() => {
    if (isOrdinaryBasic && !wasSeen) writeWorkspaceUiPreference(BASIC_KEYS_SEEN, true);
  }, [isOrdinaryBasic, wasSeen]);
  if (secrets?.problem) return <FleetProblemAlert dense severity="warning" problem={secrets.problem} heading={t('fleet.secrets.problemTitle')} onRetry={onRetry} />;
  if (secrets?.protection !== 'basic' || !isLinked || (secrets.keyStore !== 'not-answering' && wasSeen)) return null;
  return (
    <Alert severity="info" data-testid="fleet-secrets-basic">
      <Typography variant="body2" sx={{ fontWeight: 570 }}>{t('fleet.secrets.basicTitle')}</Typography>
      <Typography variant="body2">{t(secrets.keyStore === 'not-answering' ? 'fleet.secrets.basicTextNotAnswering' : 'fleet.secrets.basicText')}</Typography>
      <QuietButton href="/settings?section=encryption" sx={{ mt: 0.5, ml: -1 }}>{t('settings.section.encryption')}</QuietButton>
    </Alert>
  );
}

/** What a person should know about the whole page: what is shown is old, or could not be read. */
export default function Notices({ fleet, building, outsideProblem }: { fleet: FleetOverviewState; building: MachinesInfoState; outsideProblem: string | null }) {
  const { t, locale, formatNearTime } = useI18n();
  const { overview, problem, refreshedAt } = fleet;
  const isReached = useIsReached();
  const again = () => { void fleet.refresh(); };
  if (!overview) return null;
  return (
    <Stack spacing={1} sx={{ '&:not(:empty)': { mb: 2 } }}>
      {isReached && (
        <>
          {problem && refreshedAt && (
            <MayBeOld failure={problem} reason={saidBy(problem, t, locale)} onTryAgain={again}>
              {t('notRead.oldSince', { when: clock(new Date(refreshedAt).toISOString(), { formatNearTime }) })}
            </MayBeOld>
          )}
          {building.problem && <FleetProblemAlert dense severity="warning" problem={building.problem} heading={t('fleet.page.buildingUnreadable')} onRetry={building.reload} />}
          {outsideProblem && <Alert severity="warning">{t('machines.outside.notRead')} {outsideProblem}</Alert>}
        </>
      )}
      <KeysNotice secrets={overview.secrets} isLinked={overview.machines.length > 0} onRetry={again} />
    </Stack>
  );
}
