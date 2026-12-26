"use client";

import React from 'react';
import FactoryConnection from '@/frontend/components/Fleet/teams/FactoryConnection';
import { Fold } from '@/frontend/components/ui';
import Needs from '@/frontend/access/Needs';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { UltrateamSettings as Saved } from '@/shared/types/ultrateam';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { useReading } from '@/frontend/hooks/useReading';
import { request } from '@/frontend/utils/request';
import { SwitchRow, TextRow } from './SavedRow';

const ADDRESS = '/api/ultrateam/settings';
const USUALLY: Saved = { outsideAllowed: false };

/** Who may help an AI team from outside of FLUJO (#1706), and the server of the teams that work elsewhere (#1817). */
export default function UltrateamSettings({ open }: { open: boolean }) {
  const { t } = useI18n();
  const reading = useReading<Saved>(ADDRESS);
  const save = async (change: Partial<Saved>) => (
    reading.show(await request<Saved>(ADDRESS, 'PUT', { ...await request<Saved>(ADDRESS), ...change }))
  );
  return (
    <>
      <WhenRead from={reading} usually={USUALLY}>
        {({ outsideAllowed: isAllowed, outsideFolder }) => (
          <>
            <SwitchRow
              name="outside-members"
              label={t('ultrateam.settings.allow')}
              description={t('ultrateam.settings.warning')}
              stored={isAllowed}
              save={(outsideAllowed) => save({ outsideAllowed })}
            />
            {isAllowed && (
              <TextRow
                name="outside-folder"
                label={t('ultrateam.settings.folder')}
                placeholder="C:\work\team"
                stored={outsideFolder ?? ''}
                save={(folder) => save({ outsideFolder: folder.trim() || undefined })}
              />
            )}
          </>
        )}
      </WhenRead>
      <Fold title={t('ultrateam.fleet.connection')} defaultOpen={open}>
        <Needs right="installation"><FactoryConnection /></Needs>
      </Fold>
    </>
  );
}
