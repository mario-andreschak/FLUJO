'use client';

import { useState } from 'react';
import { useMay } from '@/frontend/access/rights';
import { QuietButton, QuietLine } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { request } from '@/frontend/utils/request';
import { NAMES_OF_APPS, type OtherApp } from '@/shared/types/broughtChats';
import { BringInSheet } from './BringInSheet';

const HERE = '/api/chat-imports/here';

/** One line on the start page for somebody who worked with other apps on this computer. Used or closed, it is gone for this person. */
export function BringInLine() {
  const { t, formatList } = useI18n();
  const [open, setOpen] = useState(false);
  const mayChange = useMay('edit');
  const mayUseComputer = useMay('host');
  const isWanted = mayChange && mayUseComputer;
  const { value, show } = useReading<{ apps: OtherApp[] }>(isWanted ? `${HERE}?apps=1` : null);
  const settle = () => {
    show({ apps: [] });
    request(HERE, 'DELETE').catch(() => undefined);
  };
  const apps = value?.apps ?? [];

  return (
    <>
      {isWanted && apps.length > 0 && (
        <QuietLine onClose={settle}>
          <QuietButton
            onClick={() => {
              setOpen(true);
              settle();
            }}
          >
            {t('bringIn.line', { apps: formatList(apps.map(app => NAMES_OF_APPS[app])) })}
          </QuietButton>
        </QuietLine>
      )}
      <BringInSheet open={open} onClose={() => setOpen(false)} />
    </>
  );
}
