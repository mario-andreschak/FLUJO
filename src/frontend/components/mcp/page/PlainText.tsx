import { Typography } from '@mui/material';

/** Words of a program, kept as they are. Long ones scroll. */
export default function PlainText({ children, label }: { children: string; label?: string }) {
  return (
    <Typography
      component="pre"
      variant="body2"
      tabIndex={0}
      aria-label={label}
      sx={{ m: 0, p: 1.5, maxHeight: '50vh', overflow: 'auto', borderRadius: 1, bgcolor: 'action.hover', fontFamily: 'monospace', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
    >
      {children}
    </Typography>
  );
}
