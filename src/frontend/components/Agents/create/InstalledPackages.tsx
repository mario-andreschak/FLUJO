'use client';

import { useState } from 'react';
import { Alert } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { useReading } from '@/frontend/hooks/useReading';
import type { PackageToInstall } from '@/frontend/components/Packages/packageToInstall';
import { ItemRow, LongList, MoreMenu, QuietButton, Section } from '@/frontend/components/ui';
import { useApps } from '@/frontend/components/mcp/page/useApps';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { DeletedSummary } from '@/shared/types/trash';
import AppsOfPackage from './AppsOfPackage';
import { readInstalled, readUpdates, uninstall, type InstalledPackage } from './packageRequests';

const PACKAGE_TOPICS = ['packages'] as const;

/** Packages that are here already: what they brought, a newer version, and taking them away. */
export default function InstalledPackages({ onInstall, onRemoved, onRecentlyDeleted }: {
  onInstall: (item: PackageToInstall) => void;
  onRemoved: (name: string, deleted: DeletedSummary, onRestored: () => void) => void;
  onRecentlyDeleted: (onRestored: () => void) => void;
}) {
  const { t, tp, formatDay, formatList } = useI18n();
  const installed = useReading('installed', readInstalled, PACKAGE_TOPICS);
  const updates = useReading('updates', readUpdates, PACKAGE_TOPICS);
  const apps = useApps();
  const doing = useDoing();
  const [left, setLeft] = useState<string[]>([]);

  const remove = (name: string) => doing.run(() => uninstall(name), result => {
    setLeft(result.left);
    if (result.deleted) onRemoved(name, result.deleted, installed.readAgain);
    void installed.readAgain();
  });
  const contentOf = ({ entityCounts, version, installedAt }: InstalledPackage) => [
    ...(['flows', 'models', 'servers', 'plannedExecutions'] as const).filter(key => entityCounts[key]).map(key => tp(`agents.package.${key}`, entityCounts[key])),
    t('agents.package.version', { version }),
    formatDay(installedAt),
  ].join(' · ');

  return (
    <Section title={t('agents.package.installed')} action={<QuietButton size="small" onClick={() => onRecentlyDeleted(installed.readAgain)}>{t('trash.recentlyDeleted')}</QuietButton>}>
      <Failed reason={doing.failed}>{t('agents.package.notRemoved')}</Failed>
      {left.length > 0 && <Alert severity="warning" onClose={() => setLeft([])}>{t('agents.package.left', { names: formatList(left) })}</Alert>}
      <Loaded from={installed} failed={t('agents.package.notRead')}>
        {list => (list.length === 0 ? t('agents.package.none') : (
          <LongList items={list} itemKey={({ packageName }) => packageName}>
            {item => {
              const update = updates.value?.[item.packageName];
              const { packageId = '', newVersion } = update ?? {};
              return (
                <>
                  <ItemRow
                    primary={item.packageName}
                    secondary={contentOf(item)}
                    trailing={(
                      <>
                        {packageId && <QuietButton changes size="small" onClick={() => onInstall({ from: { packageId }, name: item.packageName, version: newVersion, isUpdate: true })}>{t('agents.package.update', { version: newVersion ?? '' })}</QuietButton>}
                        <MoreMenu label={t('ui.list.moreFor', { name: item.packageName })} items={[{ key: 'remove', label: t('ui.list.delete'), onSelect: () => void remove(item.packageName) }]} />
                      </>
                    )}
                  />
                  <AppsOfPackage
                    of={item}
                    all={apps}
                    onInstallAgain={() => onInstall({ from: item.packageId ? { packageId: item.packageId } : { packageName: item.packageName }, name: item.packageName, version: item.version, isUpdate: true })}
                  />
                </>
              );
            }}
          </LongList>
        ))}
      </Loaded>
    </Section>
  );
}
