'use client';

/**
 * The one place a registry install option is rendered and chosen (#392).
 *
 * Spotlight and Marketplace previously carried two near-identical copies of the
 * option list (TerminalIcon / CloudIcon rows, missing-input warnings, install
 * handoff). Any change to install semantics had to be made twice. Both now render this
 * component; the behavioural differences that are real (Marketplace's trust
 * gate, Spotlight's curated env defaults) stay explicit options.
 */

import React from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Typography
} from '@mui/material';
import TerminalIcon from '@mui/icons-material/Terminal';
import CloudIcon from '@mui/icons-material/Cloud';
import type { InstallOption } from '@/utils/mcp/registry';
import { missingRequiredInputs } from '@/utils/mcp/registry';
import { useI18n } from '@/frontend/contexts/I18nContext';

export interface InstallOptionListProps {
  options: InstallOption[];
  /** Curated env defaults (Spotlight) — a provided value is not "missing". */
  envDefaults?: Record<string, string>;
  /** Trust gate (Marketplace): rows stay visible but unclickable until confirmed. */
  disabled?: boolean;
  onSelect: (option: InstallOption) => void;
}

export const InstallOptionList: React.FC<InstallOptionListProps> = ({
  options,
  envDefaults,
  disabled,
  onSelect
}) => {
  const { t, formatList } = useI18n();

  return (
    <List>
      {options.map((option, index) => {
        const missing = missingRequiredInputs(option, envDefaults);
        return (
          <ListItemButton
            key={index}
            disabled={disabled}
            aria-disabled={disabled || undefined}
            onClick={() => {
              // The trust gate is a security boundary, so it is enforced in
              // the handler rather than left to `disabled` alone: MUI renders
              // a disabled ListItemButton as a <div> that is only made
              // unclickable by `pointer-events: none`, which a synthetic
              // event (or a user stylesheet) walks straight through (#392).
              if (disabled) return;
              onSelect(option);
            }}
          >
            <ListItemIcon>
              {option.kind === 'package' ? <TerminalIcon /> : <CloudIcon />}
            </ListItemIcon>
            <ListItemText
              primary={option.label}
              secondary={
                missing.length > 0
                  ? t('mcp.marketplace.requires', { values: formatList(missing) })
                  : option.kind === 'package'
                    ? t('mcp.marketplace.runsLocal')
                    : t('mcp.marketplace.hostedRemote')
              }
              slotProps={{ primary: { sx: { wordBreak: 'break-all' } } }}
            />
          </ListItemButton>
        );
      })}
    </List>
  );
};

export interface InstallOptionPickerProps extends InstallOptionListProps {
  open: boolean;
  title: string;
  helpText?: string;
  onClose: () => void;
}

/** Dialog wrapper around {@link InstallOptionList} (used by Spotlight). */
const InstallOptionPicker: React.FC<InstallOptionPickerProps> = ({
  open,
  title,
  helpText,
  onClose,
  ...listProps
}) => {
  const { t } = useI18n();
  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        {helpText ? (
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            {helpText}
          </Typography>
        ) : null}
        <InstallOptionList {...listProps} />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('mcp.local.cancel')}</Button>
      </DialogActions>
    </Dialog>
  );
};

export default InstallOptionPicker;
