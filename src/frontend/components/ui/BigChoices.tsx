'use client';

import { useId, type ReactNode } from 'react';
import { Box, ButtonBase, Typography } from '@mui/material';

export interface BigChoice {
  key: string;
  label: string;
  /** One line that says what it means. */
  about?: ReactNode;
  icon: ReactNode;
  onChoose: () => void;
}

/** Room a choice needs to stand beside the others. */
const WIDTH = 190;

/** A few ways to go on, as big buttons beside each other. On a narrow screen they stand below each other. */
export default function BigChoices({ label, choices }: { label?: string; choices: readonly BigChoice[] }) {
  const id = useId();
  return (
    <Box
      component="ul"
      aria-label={label}
      sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1, gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${WIDTH}px), 1fr))` }}
    >
      {choices.map(({ key, label: name, about, icon, onChoose }) => (
        <Box component="li" key={key} sx={{ display: 'flex', minWidth: 0 }}>
          <ButtonBase
            aria-labelledby={`${id}-${key}`}
            aria-describedby={about ? `${id}-${key}-about` : undefined}
            onClick={onChoose}
            sx={{
              width: '100%', display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', columnGap: 1.25, rowGap: 0.25, alignContent: 'start', alignItems: 'center',
              p: 1.5, textAlign: 'left', border: 1, borderColor: 'divider', borderRadius: 1, '&:hover': { bgcolor: 'action.hover', borderColor: 'primary.main' },
            }}
          >
            <Box component="span" aria-hidden sx={{ display: 'flex', color: 'primary.main' }}>{icon}</Box>
            <Typography component="span" id={`${id}-${key}`} sx={{ fontWeight: 570, overflowWrap: 'anywhere' }}>{name}</Typography>
            {about && <Typography component="span" id={`${id}-${key}-about`} variant="body2" color="textSecondary" sx={{ gridColumn: '1 / -1', mt: 0.5, overflowWrap: 'anywhere' }}>{about}</Typography>}
          </ButtonBase>
        </Box>
      ))}
    </Box>
  );
}
