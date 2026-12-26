"use client";

import React, { useCallback, useState } from 'react';
import { IconButton, Tooltip } from '@mui/material';
import type { SxProps, Theme } from '@mui/material/styles';
import LinkRoundedIcon from '@mui/icons-material/LinkRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { copyText } from '@/frontend/utils/copyText';
import { magicLinkUrl, type MagicLinkTarget } from '@/frontend/utils/magicLink';

const FEEDBACK_MS = 1500;

export interface CopyLinkButtonProps {
  target: MagicLinkTarget;
  size?: 'small' | 'medium';
  className?: string;
  sx?: SxProps<Theme>;
  /**
   * Optional override for the idle tooltip/aria-label (#398). Placements that
   * are not next to the entity they link to (the navbar) need a more specific
   * accessible name than the generic "Copy link". The transient
   * copied/failed feedback labels are unchanged.
   */
  label?: string;
}

/**
 * Small "copy a shareable link to this entity" affordance (#374). Copies the
 * magic link built from `target` and briefly shows a "Copied"/"Failed"
 * tooltip. Ids only — never place secrets in `target.extra`.
 */
export default function CopyLinkButton({ target, size = 'small', className, sx, label: idleLabel }: CopyLinkButtonProps) {
  const { t } = useI18n();
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [attempt, setAttempt] = useState(0);
  useTimeout(() => setStatus('idle'), status === 'idle' ? null : FEEDBACK_MS, attempt);

  const handleClick = useCallback(
    async (event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      event.preventDefault();
      const url = magicLinkUrl(target);
      const succeeded = await copyText(url);
      setStatus(succeeded ? 'copied' : 'failed');
      setAttempt((count) => count + 1);
    },
    [target]
  );

  const label =
    status === 'copied'
      ? t('magicLink.copied')
      : status === 'failed'
        ? t('magicLink.copyFailed')
        : (idleLabel ?? t('magicLink.copy'));

  return (
    <Tooltip title={label} disableInteractive>
      <IconButton size={size} className={className} onClick={handleClick} aria-label={label} sx={sx}>
        <LinkRoundedIcon fontSize={size} />
      </IconButton>
    </Tooltip>
  );
}
