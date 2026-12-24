'use client';

import { useState } from 'react';
import { IconButton, InputAdornment, Menu, MenuItem, Stack, TextField, Typography } from '@mui/material';
import MoreHorizRounded from '@mui/icons-material/MoreHorizRounded';
import SearchRounded from '@mui/icons-material/SearchRounded';
import FolderAssignMenu from '@/frontend/components/shared/FolderAssignMenu';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { MODEL_VIEWS, type ModelView } from './modelOrder';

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
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'center', mb: 1.5 }}>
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
      <IconButton aria-label={t('aiModels.listMenu')} aria-haspopup="menu" onClick={event => setAnchor(event.currentTarget)}>
        <MoreHorizRounded fontSize="small" />
      </IconButton>
      <Menu anchorEl={anchor} open={anchor !== null} onClose={() => setAnchor(null)}>
        <MenuItem onClick={() => { setAnchor(null); onChooseSeveral(); }}>{t('aiModels.chooseSeveral')}</MenuItem>
        <MenuItem onClick={() => { setAnchor(null); onRecentlyDeleted(); }}>{t('trash.recentlyDeleted')}</MenuItem>
      </Menu>
    </Stack>
  );
}

/** What can be done with all chosen ones. */
export function ChosenBar({ count, folders, onStar, onFolder, onDelete, onDone }: {
  count: number;
  folders: string[];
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
      {count > 0 && (
        <>
          <QuietButton onClick={onStar}>{t('aiModels.do.star')}</QuietButton>
          <QuietButton aria-haspopup="menu" onClick={event => setAnchor(event.currentTarget)}>{t('aiModels.do.folder')}</QuietButton>
          <QuietButton onClick={onDelete}>{t('aiModels.do.delete')}</QuietButton>
        </>
      )}
      <QuietButton onClick={onDone}>{t('aiModels.chosenDone')}</QuietButton>
      <FolderAssignMenu anchorEl={anchor} open={anchor !== null} folders={folders} onClose={() => setAnchor(null)} onAssign={onFolder} />
    </Stack>
  );
}
