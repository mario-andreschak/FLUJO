'use client';

import { useState } from 'react';
import FolderAssignMenu from '@/frontend/components/shared/FolderAssignMenu';
import { ChosenBar, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';

/** What can be done with all chosen ones. */
export default function ChosenModels({ count, folders, areStarred, onAll, onStar, onFolder, onDelete, onDone }: {
  count: number;
  folders: string[];
  /** All chosen ones have a star, so it can be taken away. */
  areStarred: boolean;
  /** Missing when all are chosen. */
  onAll?: () => void;
  onStar: () => void;
  onFolder: (folder: string | undefined) => void;
  onDelete: () => void;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <ChosenBar count={count} onAll={onAll} onDone={onDone}>
      <QuietButton onClick={onStar}>{t(areStarred ? 'aiModels.do.unstar' : 'aiModels.do.star')}</QuietButton>
      <QuietButton aria-haspopup="menu" onClick={event => setAnchor(event.currentTarget)}>{t('aiModels.do.folder')}</QuietButton>
      <QuietButton onClick={onDelete}>{t('aiModels.do.delete')}</QuietButton>
      <FolderAssignMenu anchorEl={anchor} open={anchor !== null} folders={folders} onClose={() => setAnchor(null)} onAssign={onFolder} />
    </ChosenBar>
  );
}
