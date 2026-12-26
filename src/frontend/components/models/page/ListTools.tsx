'use client';

import { useState } from 'react';
import { InputAdornment, MenuItem, Stack, TextField, Typography } from '@mui/material';
import SearchRounded from '@mui/icons-material/SearchRounded';
import FolderAssignMenu from '@/frontend/components/shared/FolderAssignMenu';
import { MoreMenu, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { MODEL_VIEWS, type ModelView } from './modelOrder';
import { ForOneself } from '@/frontend/access/LookOnly';

/** Search, what the list shows, and what can be done with the whole list. */
export function ListTools({ search, onSearch, view, onView, onChooseSeveral, onRecentlyDeleted }: {
  search: string;
  onSearch: (search: string) => void;
  view: ModelView;
  onView: (view: ModelView) => void;
  onChooseSeveral: () => void;
  onRecentlyDeleted: () => void;
}) {
  const { t } = useI18n();
  return (
    <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'center', mb: 1.5 }}>
      <ForOneself>
        <TextField
          size="small"
          type="search"
          value={search}
          placeholder={t('aiModels.search')}
          onChange={event => onSearch(event.target.value)}
          slotProps={{
            htmlInput: { 'aria-label': t('aiModels.search') },
            input: { startAdornment: <InputAdornment position="start"><SearchRounded fontSize="small" /></InputAdornment> },
          }}
          sx={{ flex: '1 1 140px', minWidth: 0, '& input': { pl: 0 } }}
        />
      </ForOneself>
      <ForOneself>
        <TextField
          select
          size="small"
          value={view}
          onChange={event => onView(MODEL_VIEWS.find(item => item === event.target.value) ?? 'order')}
          slotProps={{ htmlInput: { 'aria-label': t('aiModels.view') } }}
          sx={{ flex: '0 1 auto', minWidth: 0 }}
        >
          {MODEL_VIEWS.map(item => <MenuItem key={item} value={item}>{t(`aiModels.view.${item}`)}</MenuItem>)}
        </TextField>
      </ForOneself>
      <MoreMenu
        label={t('aiModels.listMenu')}
        items={[
          { key: 'several', label: t('aiModels.chooseSeveral'), onSelect: onChooseSeveral },
          { key: 'deleted', label: t('trash.recentlyDeleted'), onSelect: onRecentlyDeleted, onlyLooks: true },
        ]}
      />
    </Stack>
  );
}

/** What can be done with all chosen ones. */
export function ChosenBar({ count, folders, areStarred, onAll, onStar, onFolder, onDelete, onDone }: {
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
  const { t, tp } = useI18n();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <Stack
      role="toolbar"
      aria-label={t('aiModels.chosenBar')}
      direction="row"
      useFlexGap
      spacing={0.5}
      sx={{ position: 'sticky', bottom: 0, zIndex: 1, flexWrap: 'wrap', alignItems: 'center', py: 1, px: 2, bgcolor: 'background.default', borderTop: 1, borderColor: 'divider' }}
    >
      <Typography role="status" sx={{ mr: 'auto' }}>{count ? tp('aiModels.chosen', count, { count }) : t('aiModels.chooseSome')}</Typography>
      {onAll && <QuietButton onClick={onAll}>{t('aiModels.chooseAll')}</QuietButton>}
      {count > 0 && (
        <>
          <QuietButton changes onClick={onStar}>{t(areStarred ? 'aiModels.do.unstar' : 'aiModels.do.star')}</QuietButton>
          <QuietButton changes aria-haspopup="menu" onClick={event => setAnchor(event.currentTarget)}>{t('aiModels.do.folder')}</QuietButton>
          <QuietButton changes onClick={onDelete}>{t('aiModels.do.delete')}</QuietButton>
        </>
      )}
      <QuietButton onClick={onDone}>{t('aiModels.chosenDone')}</QuietButton>
      <FolderAssignMenu anchorEl={anchor} open={anchor !== null} folders={folders} onClose={() => setAnchor(null)} onAssign={onFolder} />
    </Stack>
  );
}
