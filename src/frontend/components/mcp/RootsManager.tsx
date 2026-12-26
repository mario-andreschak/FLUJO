'use client';

import React, { useState } from 'react';
import { Box, Typography, IconButton, Button, Stack, Tooltip } from '@mui/material';
import { Field } from '@/frontend/components/ui';
import AddIcon from '@mui/icons-material/Add';
import FolderIcon from '@mui/icons-material/Folder';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import FolderPickerDialog from '@/frontend/components/shared/FolderPickerDialog';
import { useI18n } from '@/frontend/contexts/I18nContext';
import Trans from '@/frontend/components/shared/Trans';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';

interface RootsManagerProps {
  roots: string[];
  onChange: (roots: string[]) => void;
}

/**
 * Per-server "Workspace folders" (MCP roots). Each entry is a folder path or `file://`
 * URI (and may use `${global:VAR}` for automation). Advisory scoping the server can read
 * via roots/list — NOT a hard sandbox. The roots capability is always declared; leaving
 * this empty means the server's own root dir (rootPath) is its default workspace folder.
 */
const RootsManager: React.FC<RootsManagerProps> = ({ roots, onChange }) => {
  const { t } = useI18n();
  const isLookOnly = useIsLookOnly();
  const list = Array.isArray(roots) ? roots : [];
  // Which row's backend folder picker is open (null = closed).
  const [pickIndex, setPickIndex] = useState<number | null>(null);

  const update = (index: number, value: string) => {
    onChange(list.map((r, i) => (i === index ? value : r)));
  };
  const add = () => onChange([...list, '']);
  const remove = (index: number) => onChange(list.filter((_, i) => i !== index));

  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', mb: 0.5 }}>
        <FolderIcon fontSize="small" sx={{ mr: 1, color: 'text.secondary' }} />
        <Typography variant="subtitle1">{t('mcp.local.roots.title')}</Typography>
      </Box>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1.5 }}>
        <Trans
          message="mcp.local.roots.help"
          values={{ binding: <code>{'${global:VAR}'}</code> }}
        />
      </Typography>

      <Stack spacing={1}>
        {list.map((root, index) => (
          <Box key={index} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Field
              isLabelHidden
              label={t('mcp.local.roots.title')}
              size="small"
              fullWidth
              placeholder="/path/to/folder or file:///path"
              value={root}
              onChange={(e) => update(index, e.target.value)}
            />
            {!isLookOnly && (
              <>
                <Tooltip title={t('mcp.local.roots.browse')}>
                  <IconButton size="small" onClick={() => setPickIndex(index)} aria-label={t('mcp.local.roots.browse')}>
                    <FolderOpenIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
                <Tooltip title={t('mcp.local.roots.remove')}>
                  <IconButton size="small" onClick={() => remove(index)} aria-label={t('mcp.local.roots.remove')}>
                    <ActionIcon.Delete fontSize="small" />
                  </IconButton>
                </Tooltip>
              </>
            )}
          </Box>
        ))}
      </Stack>

      {!isLookOnly && (
        <Button size="small" startIcon={<AddIcon />} onClick={add} sx={{ mt: 1 }}>
          {t('mcp.local.roots.add')}
        </Button>
      )}

      <FolderPickerDialog
        open={pickIndex !== null}
        title={t('mcp.local.roots.choose')}
        initialPath={pickIndex !== null ? list[pickIndex] || undefined : undefined}
        onClose={() => setPickIndex(null)}
        onSelect={(path) => {
          if (pickIndex !== null) {
            update(pickIndex, path);
          }
        }}
      />
    </Box>
  );
};

export default RootsManager;
