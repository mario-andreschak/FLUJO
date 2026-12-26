'use client';

import { Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Answerer } from './answerers';
import { useConnectionTitle, type Connection } from './connections';
import { ConnectMenu, ConnectPage, KeysMenu } from './ConnectPages';
import { SheetAt, SheetPages, useSheetPages } from './sheetPages';

/** `menu` shows all ways, `keys` the ones with a key. */
export type ConnectPlace = Connection | 'menu' | 'keys';

/** Every way to connect an AI, over the page. What the person typed stays where it is. */
export function ConnectSheet({ at, isSending, onClose, onConnected }: {
  /** Closed when missing. */
  at: ConnectPlace | undefined;
  /** A message waits for the AI. */
  isSending: boolean;
  onClose: () => void;
  onConnected: (answerer: Answerer) => void;
}) {
  const { t } = useI18n();
  return (
    <SheetAt at={at} title={t('chat.connect.title')} onClose={onClose}>
      {place => <Ways at={place} isSending={isSending} onConnected={onConnected} />}
    </SheetAt>
  );
}

function Ways({ at, isSending, onConnected }: { at: ConnectPlace; isSending: boolean; onConnected: (answerer: Answerer) => void }) {
  const { t } = useI18n();
  const pages = useSheetPages<ConnectPlace>(at === 'menu' ? ['menu'] : ['menu', at]);
  const connectionTitle = useConnectionTitle();
  const titleOf = (page: ConnectPlace) => {
    if (page === 'menu') return t('chat.connect.title');
    return page === 'keys' ? t('chat.connect.withKey') : connectionTitle(page);
  };
  return (
    <SheetPages
      of={pages}
      titleOf={titleOf}
      above={isSending && <Typography variant="body2" color="textSecondary">{t('chat.start.waitsForAi')}</Typography>}
    >
      {page => {
        if (page === 'menu') return <ConnectMenu onOpen={pages.open} />;
        if (page === 'keys') return <KeysMenu isTitleShown={false} onOpen={pages.open} />;
        return <ConnectPage connection={page} onOpen={pages.open} onConnected={onConnected} />;
      }}
    </SheetPages>
  );
}
