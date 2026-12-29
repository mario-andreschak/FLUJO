"use client";

import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  IconButton,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import { Field } from '@/frontend/components/ui';
import FolderIcon from '@mui/icons-material/Folder';
import InsertDriveFileOutlinedIcon from '@mui/icons-material/InsertDriveFileOutlined';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import HomeIcon from '@mui/icons-material/Home';
import { createLogger } from '@/utils/logger';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { RequestError } from '@/frontend/utils/request';
import { Reason } from '@/frontend/components/ui';

const log = createLogger('frontend/components/shared/FolderPicker');

interface BrowseEntry {
  name: string;
  path: string;
  isDirectory: boolean;
}

interface BrowseResponse {
  path: string;
  parent: string | null;
  home: string;
  sep: string;
  drives: string[];
  entries: BrowseEntry[];
  error?: string;
}

export interface FolderPickerProps {
  /** Allow picking files too; folders are always navigable. */
  selectFiles?: boolean;
  /** Offer "Select this folder"; turn off when only a file will do. */
  selectFolders?: boolean;
  /** Where to start browsing; the backend's home directory when left out or missing. */
  initialPath?: string;
  onClose: () => void;
  onSelect: (path: string) => void;
}

export const parentOf = (target: string) => {
  const trimmed = target.replace(/[\\/]+$/, '');
  const folder = trimmed.replace(/[\\/][^\\/]*$/, '');
  if (folder === trimmed) return '';
  if (folder === '' && /^[\\/]/.test(trimmed)) return trimmed[0];
  return /^[A-Za-z]:$/.test(folder) ? `${folder}\\` : folder;
};

async function browse(target?: string): Promise<{ body: BrowseResponse; status: number; failed: boolean }> {
  const query = target ? `?path=${encodeURIComponent(target)}` : '';
  const response = await fetch(`/api/browse${query}`);
  const body = (await response.json()) as BrowseResponse;
  return { body, status: response.status, failed: !response.ok || Boolean(body.error) };
}

/**
 * Browse the BACKEND filesystem (via /api/browse) and pick a folder or file.
 * FLUJO's backend may run on a different machine than the browser, and picked
 * paths are consumed by the backend (file-watch triggers, MCP server args,
 * workspace folders) — so this deliberately does NOT use the browser's own
 * file dialogs, which can neither browse the backend nor return real paths.
 */
export default function FolderPicker({
  selectFiles = false,
  selectFolders = true,
  initialPath,
  onClose,
  onSelect,
}: FolderPickerProps) {
  const { t } = useI18n();
  const [data, setData] = useState<BrowseResponse | null>(null);
  const [pathInput, setPathInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  /** Lists `target`; the caller shows the loading state first. */
  const browseTo = useCallback((target?: string, homeIfMissing = false) => browse(target)
    .then(async (listing) => {
      if (!listing.failed || !homeIfMissing || !target) return listing;
      const parent = listing.body.error === 'This path is not a folder' ? parentOf(target) : '';
      if (parent && parent !== target) {
        const fromParent = await browse(parent);
        if (!fromParent.failed) return fromParent;
      }
      return browse();
    })
    .then((listing) => {
      const { body } = listing;
      if (listing.failed) {
        setError(new RequestError(body, listing.status).message);
        return;
      }
      setData(body);
      setPathInput(body.path);
    })
    .catch((err) => {
      log.warn('Browse failed', err);
      setError(t('folderPicker.backendError'));
    })
    .finally(() => setLoading(false)), [t]);

  const load = useCallback((target?: string) => {
    setLoading(true);
    setError(null);
    return browseTo(target);
  }, [browseTo]);

  useEffect(() => {
    void browseTo(initialPath || undefined, true);
  }, [initialPath, browseTo]);

  const pick = (value: string) => {
    onSelect(value);
    onClose();
  };

  return (
    <Stack spacing={1.5}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <Tooltip title={t('folderPicker.up')}>
          <span>
            <IconButton
              size="small"
              disabled={!data?.parent || loading}
              onClick={() => data?.parent && void load(data.parent)}
            >
              <ArrowUpwardIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip title={t('folderPicker.home')}>
          <span>
            <IconButton size="small" disabled={loading} onClick={() => void load()}>
              <HomeIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
        <Field
          isLabelHidden
          label={t('folderPicker.pathPlaceholder')}
          fullWidth
          size="small"
          value={pathInput}
          onChange={(e) => setPathInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void load(pathInput);
            }
          }}
          placeholder={t('folderPicker.pathPlaceholder')}
        />
      </Box>

      {data && data.drives.length > 0 && (
        <Box sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap' }}>
          {data.drives.map(drive => (
            <Chip
              key={drive}
              label={drive}
              size="small"
              variant={data.path.toLowerCase().startsWith(drive.toLowerCase()) ? 'filled' : 'outlined'}
              onClick={() => void load(drive)}
            />
          ))}
        </Box>
      )}

      {error && <Alert severity="error"><Reason>{error}</Reason></Alert>}

      <Box sx={{ minHeight: 240, maxHeight: '45vh', overflow: 'auto', border: 1, borderColor: 'divider', borderRadius: 1 }}>
        {loading && (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
            <CircularProgress size={24} />
          </Box>
        )}
        {!loading && data && data.entries.length === 0 && (
          <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>
            {t('folderPicker.empty')}
          </Typography>
        )}
        {!loading && (
          <List dense disablePadding>
            {data?.entries.map(entry => (
              <ListItemButton
                key={entry.path}
                disabled={!entry.isDirectory && !selectFiles}
                onClick={() => (entry.isDirectory ? void load(entry.path) : pick(entry.path))}
              >
                <ListItemIcon sx={{ minWidth: 34 }}>
                  {entry.isDirectory ? (
                    <FolderIcon fontSize="small" color="primary" />
                  ) : (
                    <InsertDriveFileOutlinedIcon fontSize="small" />
                  )}
                </ListItemIcon>
                <ListItemText
                  primary={entry.name}
                  slotProps={{ primary: { noWrap: true } }}
                />
              </ListItemButton>
            ))}
          </List>
        )}
      </Box>
      <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        {selectFolders && (
          <Button
            variant="contained"
            disabled={!data || loading}
            onClick={() => data && pick(data.path)}
          >
            {t('folderPicker.select')}
          </Button>
        )}
      </Stack>
    </Stack>
  );
}
