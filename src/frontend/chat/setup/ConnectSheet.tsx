'use client';

import { Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Answerer } from './answerers';
import { ConnectMenu, ConnectPage, useConnectionTitle, type Connection } from './ConnectPages';
import { SheetPages, useSheetPages } from './sheetPages';

/** Every way to connect an AI, over the page. What the person typed stays where it is. */
export function ConnectSheet({ at, onClose, onConnected }: {
  /** `menu` shows all ways. Closed when missing. */
  at: Connection | 'menu' | undefined;
  onClose: () => void;
  onConnected: (answerer: Answerer) => void;
}) {
  const { t } = useI18n();
  return (
    <Sheet open={at !== undefined} title={t('chat.connect.title')} onClose={onClose}>
      {at !== undefined && <Ways key={at} at={at} onConnected={onConnected} />}
    </Sheet>
  );
}

function Ways({ at, onConnected }: { at: Connection | 'menu'; onConnected: (answerer: Answerer) => void }) {
  const { t } = useI18n();
  const pages = useSheetPages<Connection | 'menu'>(at === 'menu' ? ['menu'] : ['menu', at]);
  const titleOf = useConnectionTitle();
  return (
    <SheetPages of={pages} titleOf={page => page === 'menu' ? t('chat.connect.title') : titleOf(page)}>
      {page => page === 'menu'
        ? <ConnectMenu onOpen={pages.open} />
        : <ConnectPage connection={page} onConnected={onConnected} />}
    </SheetPages>
  );
}
