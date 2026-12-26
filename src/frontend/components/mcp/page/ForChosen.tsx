'use client';

import { useState } from 'react';
import FolderAssignMenu from '@/frontend/components/shared/FolderAssignMenu';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { folderOf, type AppConfig } from './appFacts';
import type { AppChanges } from './appsStore';

/** What can be done with all chosen apps. */
export default function ForChosen({ apps, folders, onSwitch, onChange, onDelete }: {
  apps: readonly AppConfig[];
  folders: string[];
  onSwitch: (isOn: boolean) => void;
  onChange: (changes: AppChanges) => void;
  onDelete: () => void;
}) {
  const { t } = useI18n();
  const [folderAt, setFolderAt] = useState<HTMLElement | null>(null);
  const areStarred = apps.every(({ favorite }) => favorite);
  const [folder, ...others] = new Set(apps.map(folderOf));
  return (
    <>
      {apps.some(({ disabled }) => disabled) && <QuietButton changes onClick={() => onSwitch(true)}>{t('apps.do.on')}</QuietButton>}
      {apps.some(({ disabled }) => !disabled) && <QuietButton changes onClick={() => onSwitch(false)}>{t('apps.do.off')}</QuietButton>}
      <QuietButton changes onClick={() => onChange({ favorite: !areStarred })}>{t(areStarred ? 'ui.list.unstar' : 'ui.list.star')}</QuietButton>
      <QuietButton changes aria-haspopup="menu" onClick={event => setFolderAt(event.currentTarget)}>{t('ui.list.folder')}</QuietButton>
      <QuietButton changes onClick={onDelete}>{t('ui.list.delete')}</QuietButton>
      <FolderAssignMenu
        anchorEl={folderAt}
        open={folderAt !== null}
        currentFolder={others.length ? undefined : folder || undefined}
        folders={folders}
        onClose={() => setFolderAt(null)}
        onAssign={next => onChange({ folder: next ?? '' })}
      />
    </>
  );
}
