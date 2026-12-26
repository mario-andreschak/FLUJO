'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { readMorePackages, type PackagePages } from '@/frontend/components/Packages/registryPages';
import { CutText, Field, Found, ItemRow, LongList, MainButton, MoreMenu, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDebouncedCallback } from '@/frontend/hooks/timing';
import { useMoreOnScroll } from '@/frontend/hooks/useMoreOnScroll';
import { packageService } from '@/frontend/services/packages';
import { registryService } from '@/frontend/services/registry';
import type { RegistryPackageSummary } from '@/shared/types/package/registry';

const TYPING_MS = 400;

export interface PackageToInstall {
  id: string;
  name: string;
  version?: string;
  isUpdate?: boolean;
}

/** Whether a package was published by this account. The directory shows it as `@publisher/package`. */
function isPackageOwnedBy({ id, handle }: Pick<RegistryPackageSummary, 'id' | 'handle'>, publisher: string | null): boolean {
  const plain = (text: string) => text.trim().replace(/^@/, '').toLocaleLowerCase();
  const owner = plain(publisher ?? '');
  const shown = plain(handle ?? '') || (id.includes('/') ? plain(id) : '');
  return owner !== '' && shown.split('/')[0] === owner;
}

/** Searches the directory for agents other people made. */
export default function FindPackages({ search, onSearch, onInstall }: { search: string; onSearch: (search: string) => void; onInstall: (item: PackageToInstall) => void }) {
  const { t, tp, formatNumber } = useI18n();
  const [pages, setPages] = useState<PackagePages>();
  const [isBusy, setBusy] = useState(true);
  const [failed, setFailed] = useState<string>();
  const [publisher, setPublisher] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<RegistryPackageSummary>();
  const latest = useRef(0);

  const read = useCallback((text: string, held?: PackagePages) => {
    const turn = ++latest.current;
    const isWanted = () => turn === latest.current;
    return readMorePackages(page => packageService.searchRegistry({ q: text.trim() || undefined, page }), held).then(
      found => { if (isWanted()) { setPages(found); setFailed(undefined); setBusy(false); } },
      (error: unknown) => { if (isWanted()) { setFailed(error instanceof Error ? error.message : String(error)); setBusy(false); } },
    );
  }, []);
  const first = useRef(search);
  useEffect(() => {
    void read(first.current);
    registryService.getStatus().then(status => setPublisher(status.signedIn ? status.publisherHandle : null), () => undefined);
  }, [read]);
  const find = (text: string) => { setBusy(true); void read(text); };
  const findSoon = useDebouncedCallback(find, TYPING_MS);
  const more = () => { setBusy(true); void read(search, pages); };
  const moreRef = useMoreOnScroll(pages?.hasMore && !isBusy && !failed ? more : null);

  const takeOut = async (item: RegistryPackageSummary) => {
    setLeaving(undefined);
    setFailed(undefined);
    try {
      const answer = await registryService.deletePackage(item.id);
      if (!answer.ok) throw new Error(answer.error);
      find(search);
    } catch (error) {
      setFailed(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <Section title={t('agents.package.find')} description={t('agents.package.find.about')}>
      <Stack spacing={1.5}>
        <Field type="search" label={t('agents.package.search')} value={search} onChange={event => { onSearch(event.target.value); findSoon(event.target.value); }} />
        <Found search={search} count={isBusy || failed ? undefined : pages?.items.length} />
        <Failed reason={failed}>{t('agents.package.notFound')}</Failed>
        {failed && <QuietButton onClick={() => find(search)} sx={{ alignSelf: 'flex-start' }}>{t('ui.tryAgain')}</QuietButton>}
        {leaving && (
          <Stack role="group" aria-label={t('agents.package.takeOut')} spacing={1} sx={{ alignItems: 'flex-start' }}>
            <Typography>{t('agents.package.takeOut.for', { name: leaving.name })}</Typography>
            <Stack direction="row" spacing={1}>
              <MainButton onClick={() => void takeOut(leaving)}>{t('agents.package.takeOut')}</MainButton>
              <QuietButton autoFocus onClick={() => setLeaving(undefined)}>{t('common.cancel')}</QuietButton>
            </Stack>
          </Stack>
        )}
        {pages && !isBusy && pages.items.length === 0 && <Typography color="textSecondary">{t('ui.list.nothingFound')}</Typography>}
        <LongList items={pages?.items ?? []} itemKey={({ id }) => id} label={t('agents.package.find')} first={Infinity}>
          {item => (
            <ItemRow
              onSelect={() => onInstall({ id: item.id, name: item.name, version: item.latestVersion })}
              primary={item.name}
              secondary={(
                <>
                  {item.description && <CutText lines={2} variant="body2">{item.description}</CutText>}
                  {[item.handle, tp('agents.package.installs', item.downloads, { count: formatNumber(item.downloads) })].filter(Boolean).join(' · ')}
                </>
              )}
              trailing={isPackageOwnedBy(item, publisher) ? (
                <MoreMenu label={t('ui.list.moreFor', { name: item.name })} items={[{ key: 'out', label: t('agents.package.takeOut'), onSelect: () => setLeaving(item) }]} />
              ) : undefined}
            />
          )}
        </LongList>
        <Typography role="status" variant="body2" color="textSecondary">{isBusy && t('common.loading')}</Typography>
        {pages?.hasMore && !isBusy && <QuietButton ref={moreRef} onClick={more} sx={{ alignSelf: 'flex-start' }}>{t('agents.package.more')}</QuietButton>}
      </Stack>
    </Section>
  );
}
