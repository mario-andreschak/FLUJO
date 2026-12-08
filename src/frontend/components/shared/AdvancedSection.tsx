'use client';

import React, { useId } from 'react';
import { Box, Button, Collapse } from '@mui/material';
import type { SxProps, Theme } from '@mui/material/styles';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import { useUiPreference } from '@/frontend/hooks/useUiPreference';
import { useI18n } from '@/frontend/contexts/I18nContext';

interface AdvancedSectionProps {
  /** Names the form; whether its section is open is remembered per name. */
  id: string;
  children: React.ReactNode;
  /** Opens the section regardless of the remembered choice, for example while a field inside has an error. */
  forceOpen?: boolean;
  sx?: SxProps<Theme>;
}

/**
 * Keeps the fields a newcomer rarely needs one click away, under "Show advanced
 * options", and remembers whether the person left it open (#1567).
 */
export default function AdvancedSection({ id, children, forceOpen = false, sx }: AdvancedSectionProps) {
  const { t } = useI18n();
  const [remembered, setRemembered] = useUiPreference(`flujo-ui:advanced:${id}`, false);
  const open = forceOpen || remembered;
  const regionId = useId();

  return (
    <Box sx={sx}>
      <Button
        size="small"
        onClick={() => setRemembered(!open)}
        aria-expanded={open}
        aria-controls={regionId}
        endIcon={<ExpandMoreRoundedIcon sx={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 150ms' }} />}
        sx={{ textTransform: 'none', px: 0.5 }}
      >
        {t(open ? 'common.advanced.hide' : 'common.advanced.show')}
      </Button>
      <Collapse in={open} id={regionId}>
        {children}
      </Collapse>
    </Box>
  );
}
