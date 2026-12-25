'use client';

import { Box, FormControlLabel, Radio, Typography } from '@mui/material';

/** One of several, with what it means below its name. */
export default function Choice({ value, label, lines, disabled }: { value: string | number; label: string; lines: readonly string[]; disabled?: boolean }) {
  return (
    <FormControlLabel
      value={value}
      disabled={disabled}
      control={<Radio size="small" />}
      sx={{ mx: 0, alignItems: 'flex-start', py: 0.5 }}
      label={(
        <Box sx={{ pt: 0.75 }}>
          <Typography sx={{ fontWeight: 570 }}>{label}</Typography>
          {lines.map((line) => <Typography key={line} variant="body2" color="textSecondary">{line}</Typography>)}
        </Box>
      )}
    />
  );
}
