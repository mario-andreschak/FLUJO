"use client";

import React from 'react';
import { Box, Typography } from '@mui/material';
import { AllowedForGood, permissionsAddress } from '@/frontend/components/approvals/AllowedForGood';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { request } from '@/frontend/utils/request';
import { LEVELS_TO_CHOOSE, WHAT_MATTERS, type ChosenLevel, type PermissionsAnswer } from '@/shared/types/approval';
import { ChoiceRow } from './SavedRow';

const ADDRESS = permissionsAddress();
const TOPICS = ['permissions'] as const;
const USUALLY: PermissionsAnswer = { permissions: [], atLeast: 'never', mayChangeAtLeast: true };

/** The rules for every chat, how often this computer asks at least, and what was allowed for good. */
export default function ApprovalSettings() {
  const { t } = useI18n();
  const reading = useReading<PermissionsAnswer>(ADDRESS, undefined, TOPICS);
  return (
    <WhenRead from={reading} usually={USUALLY}>
      {({ atLeast, mayChangeAtLeast, permissions }) => (
        <>
          <ChoiceRow<ChosenLevel>
            name="asks-at-least"
            label={t('settings.approvals.atLeast')}
            description={t(mayChangeAtLeast ? 'settings.approvals.atLeastHelp' : 'settings.approvals.atLeastAdmin')}
            disabled={!mayChangeAtLeast}
            stored={atLeast}
            save={async (level) => reading.show(await request<PermissionsAnswer>(ADDRESS, 'PUT', { atLeast: level }))}
            options={LEVELS_TO_CHOOSE.toReversed().map((level) => ({ value: level, label: t(`settings.approvals.atLeast.${level}`) }))}
          />
          <Typography component="h3" sx={{ mt: 2, fontWeight: 570 }}>{t('settings.approvals.whatMatters')}</Typography>
          <Typography data-known variant="body2" color="textSecondary">{t('settings.approvals.whatMattersHelp')}</Typography>
          <Box component="ul" data-known sx={{ my: 1, pl: 2.5, columnWidth: 300, columnGap: 4 }}>
            {WHAT_MATTERS.map((kind) => <li key={kind}>{t(`approvals.kind.${kind}`)}</li>)}
          </Box>
          <Typography component="h3" sx={{ mt: 2, fontWeight: 570 }}>{t('approvals.allowed')}</Typography>
          {permissions.length === 0 && <Typography color="textSecondary">{t('approvals.nothingAllowed')}</Typography>}
          <AllowedForGood permissions={permissions} onChange={reading.show} />
        </>
      )}
    </WhenRead>
  );
}
