'use client';

import { useRef, useState } from 'react';
import { Divider, IconButton, InputAdornment, Menu, MenuItem, Stack, TextField, Typography } from '@mui/material';
import MoreHorizRounded from '@mui/icons-material/MoreHorizRounded';
import SearchRounded from '@mui/icons-material/SearchRounded';
import FolderAssignMenu from '@/frontend/components/shared/FolderAssignMenu';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { MCP_FORMATS, type McpFormatId } from '@/utils/mcp/mcpFormats';
import { APP_VIEWS, type AppView } from './appOrder';

/** Search, what the list shows, and what can be done with the whole list. */
export function ListTools({ search, onSearch, view, onView, onChooseSeveral, onFile, onExport, onComputer, onRecentlyDeleted }: {
  search: string;
  onSearch: (search: string) => void;
  view: AppView;
  onView: (view: AppView) => void;
  onChooseSeveral: () => void;
  /** A bundle or a list of apps the person picked. */
  onFile: (file: File) => void;
  onExport: (format: McpFormatId) => void;
  onComputer: () => void;
  onRecentlyDeleted: () => void;
}) {
  const { t } = useI18n();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const files = useRef<HTMLInputElement>(null);
  const item = (label: string, act: () => void) => (
    <MenuItem key={label} onClick={() => { setAnchor(null); act(); }}>{label}</MenuItem>
  );
  return (
    <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'center', mb: 1.5 }}>
      <TextField
        size="small"
        type="search"
        value={search}
        placeholder={t('apps.search')}
        onChange={event => onSearch(event.target.value)}
        slotProps={{
          htmlInput: { 'aria-label': t('apps.search') },
          input: { startAdornment: <InputAdornment position="start"><SearchRounded fontSize="small" /></InputAdornment> },
        }}
        sx={{ flex: '1 1 140px', minWidth: 0, '& input': { pl: 0 } }}
      />
      <TextField
        select
        size="small"
        value={view}
        onChange={event => onView(APP_VIEWS.find(option => option === event.target.value) ?? 'folders')}
        slotProps={{ htmlInput: { 'aria-label': t('apps.view') } }}
        sx={{ flex: '0 1 auto', minWidth: 0 }}
      >
        {APP_VIEWS.map(option => <MenuItem key={option} value={option}>{t(`apps.view.${option}`)}</MenuItem>)}
      </TextField>
      <IconButton aria-label={t('apps.listMenu')} aria-haspopup="menu" onClick={event => setAnchor(event.currentTarget)}>
        <MoreHorizRounded fontSize="small" />
      </IconButton>
      <input
        ref={files}
        hidden
        type="file"
        accept=".mcpb,.dxt,.json,application/json"
        aria-label={t('apps.import')}
        onChange={event => {
          const [file] = event.target.files ?? [];
          event.target.value = '';
          if (file) onFile(file);
        }}
      />
      <Menu anchorEl={anchor} open={anchor !== null} onClose={() => setAnchor(null)}>
        {item(t('apps.chooseSeveral'), onChooseSeveral)}
        <Divider />
        <MenuItem onClick={() => { setAnchor(null); files.current?.click(); }}>{t('apps.import')}</MenuItem>
        {MCP_FORMATS.map(({ id, label }) => item(t('apps.export', { program: label }), () => onExport(id)))}
        <Divider />
        {item(t('apps.computer'), onComputer)}
        {item(t('trash.recentlyDeleted'), onRecentlyDeleted)}
      </Menu>
    </Stack>
  );
}

/** What can be done with all chosen ones. */
export function ChosenBar({ count, folders, onAll, onSwitch, onStar, onFolder, onDelete, onDone }: {
  count: number;
  folders: string[];
  onAll: () => void;
  onSwitch: (on: boolean) => void;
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
      aria-label={t('apps.chosenBar')}
      direction="row"
      useFlexGap
      spacing={0.5}
      sx={{ position: 'sticky', bottom: 0, zIndex: 1, flexWrap: 'wrap', alignItems: 'center', py: 1, px: 2, bgcolor: 'background.default', borderTop: 1, borderColor: 'divider' }}
    >
      <Typography role="status" sx={{ mr: 'auto' }}>{count ? tp('apps.chosen', count, { count }) : t('apps.chooseSome')}</Typography>
      <QuietButton onClick={onAll}>{t('apps.chooseAll')}</QuietButton>
      {count > 0 && (
        <>
          <QuietButton onClick={() => onSwitch(true)}>{t('apps.do.on')}</QuietButton>
          <QuietButton onClick={() => onSwitch(false)}>{t('apps.do.off')}</QuietButton>
          <QuietButton onClick={onStar}>{t('apps.do.star')}</QuietButton>
          <QuietButton aria-haspopup="menu" onClick={event => setAnchor(event.currentTarget)}>{t('apps.do.folder')}</QuietButton>
          <QuietButton onClick={onDelete}>{t('apps.do.delete')}</QuietButton>
        </>
      )}
      <QuietButton onClick={onDone}>{t('apps.chosenDone')}</QuietButton>
      <FolderAssignMenu anchorEl={anchor} open={anchor !== null} folders={folders} onClose={() => setAnchor(null)} onAssign={onFolder} />
    </Stack>
  );
}
