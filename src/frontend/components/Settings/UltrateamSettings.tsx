"use client";

import React from 'react';
import FleetConnectionForm from '@/frontend/components/Waves/FleetConnectionForm';
import { Fold } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { UltrateamSettings as Saved } from '@/shared/types/ultrateam';
import { request, useReading } from './api';
import { SwitchRow, TextRow } from './SavedRow';

const ADDRESS = '/api/ultrateam/settings';

/** Who may help an AI team from outside of FLUJO (#1706), and the server of the teams that work elsewhere (#1817). */
export default function UltrateamSettings({ open }: { open: boolean }) {
  const { t } = useI18n();
  const { value: saved, show } = useReading<Saved>(ADDRESS);
  const save = async (change: Partial<Saved>) => show(await request<Saved>(ADDRESS, 'PUT', { ...saved, ...change }));
  return (
    <>
      {saved && (
        <SwitchRow
          name="outside-members"
          label={t('ultrateam.settings.allow')}
          description={t('ultrateam.settings.warning')}
          stored={saved.outsideAllowed}
          save={(outsideAllowed) => save({ outsideAllowed })}
        />
      )}
      {saved?.outsideAllowed && (
        <TextRow
          name="outside-folder"
          label={t('ultrateam.settings.folder')}
          placeholder="C:\work\team"
          stored={saved.outsideFolder ?? ''}
          save={(folder) => save({ outsideFolder: folder.trim() || undefined })}
        />
      )}
      <Fold title={t('ultrateam.fleet.connection')} defaultOpen={open}>
        <FleetConnectionForm fleetIds={[]} onSaved={() => undefined} />
      </Fold>
    </>
  );
}
