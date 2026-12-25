'use client';

import { SheetPages, useSheetPages } from '@/frontend/chat/setup/sheetPages';
import { Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AddPage } from '../useAppAddress';
import AddMenu from './AddMenu';
import AiSearch from './AiSearch';
import BundlePage from './BundlePage';
import MyselfPage from './MyselfPage';
import OfferPage from './OfferPage';
import type { AppOffer, NewApp } from './offers';
import RepositoryPage from './RepositoryPage';

type Page =
  | { kind: 'menu' }
  | { kind: 'ai'; wish: string }
  | { kind: 'myself'; draft?: NewApp }
  | { kind: 'offer'; offer: AppOffer }
  | { kind: 'repository'; repositoryUrl: string }
  | { kind: 'bundle'; file: File };

export interface AddingActions {
  /** Rejects with the reason when it did not work. `skipped` names what was pasted along and is no app, `note` is something to know. */
  onAdd: (apps: NewApp[], skipped?: string[], note?: string) => Promise<void>;
  /** The app was added on the way, such as one from a bundle. */
  onAdded: (name: string) => Promise<void>;
  onOpen: (name: string) => void;
}

const firstPages = (at: AddPage | File): Page[] => {
  if (at instanceof File) return [{ kind: 'bundle', file: at }];
  if (at === 'ai') return [{ kind: 'menu' }, { kind: 'ai', wish: '' }];
  return at === 'myself' ? [{ kind: 'menu' }, { kind: 'myself' }] : [{ kind: 'menu' }];
};

function Ways({ at, onAdd, onAdded, onOpen }: AddingActions & { at: AddPage | File }) {
  const { t } = useI18n();
  const pages = useSheetPages<Page>(firstPages(at));
  const { open } = pages;
  const titleOf = (page: Page) => {
    switch (page.kind) {
      case 'offer': return page.offer.title;
      case 'repository': return 'GitHub';
      case 'ai': return t('apps.add.ai');
      case 'myself': return t('apps.add.myself');
      default: return t('apps.add');
    }
  };
  const add = (app: NewApp, note?: string) => onAdd([app], undefined, note);
  const download = (repositoryUrl: string) => open({ kind: 'repository', repositoryUrl });

  return (
    <SheetPages of={pages} titleOf={titleOf}>
      {page => {
        switch (page.kind) {
          case 'menu': return (
            <AddMenu
              onOffer={offer => open({ kind: 'offer', offer })}
              onGithub={download}
              onApps={onAdd}
              onAi={wish => open({ kind: 'ai', wish })}
              onMyself={() => open({ kind: 'myself' })}
            />
          );
          case 'ai': return <AiSearch wish={page.wish} onOffer={offer => open({ kind: 'offer', offer })} />;
          case 'myself': return <MyselfPage draft={page.draft} onAdd={add} />;
          case 'offer': return <OfferPage offer={page.offer} onAdd={add} onDownload={download} onOpen={onOpen} />;
          case 'repository': return <RepositoryPage repositoryUrl={page.repositoryUrl} onAdd={add} onMyself={draft => open({ kind: 'myself', draft })} />;
          case 'bundle': return <BundlePage file={page.file} onAdded={onAdded} />;
        }
      }}
    </SheetPages>
  );
}

const keyOf = (at: AddPage | File) => at instanceof File ? `${at.name}:${at.lastModified}:${at.size}` : at;

/** Every way to add an app, starting with one field that understands what is pasted into it. */
export default function AddAppSheet({ at, onClose, ...actions }: AddingActions & {
  /** A page, or a bundle to look at. Closed when missing. */
  at: AddPage | File | undefined;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <Sheet open={at !== undefined} title={t('apps.add')} onClose={onClose}>
      {at !== undefined && <Ways key={keyOf(at)} at={at} {...actions} />}
    </Sheet>
  );
}
