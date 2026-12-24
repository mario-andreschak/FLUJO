import type { ReactNode } from 'react';
import { Box, Typography } from '@mui/material';

export interface NumberCardProps {
  title: string;
  /** The number itself. */
  value: ReactNode;
  /** Words instead of a number stand smaller. */
  isText?: boolean;
  children?: ReactNode;
  /** What the number means, below it. */
  note?: ReactNode;
}

export default function NumberCard({ title, value, isText = false, children, note }: NumberCardProps) {
  return (
    <Box
      component="li"
      aria-label={title}
      sx={{ minWidth: 0, display: 'flex', flexDirection: 'column', border: 1, borderColor: 'divider', borderRadius: '12px', px: 2, py: 1.75, overflowWrap: 'anywhere' }}
    >
      <Typography sx={{ fontWeight: 600 }}>{title}</Typography>
      <Typography variant={isText ? 'body1' : 'h1'} component="p" sx={{ my: 0.25 }}>{value}</Typography>
      {children}
      {note ? <Typography component="div" variant="body2" color="textSecondary" sx={{ mt: 'auto', pt: 0.5 }}>{note}</Typography> : null}
    </Box>
  );
}

export function NumberCards({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box
      component="ul"
      aria-label={label}
      sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(240px, 100%), 1fr))', gap: 1.5 }}
    >
      {children}
    </Box>
  );
}
