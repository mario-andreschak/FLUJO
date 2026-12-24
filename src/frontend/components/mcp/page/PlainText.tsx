import { Box } from '@mui/material';

/** Words of a program, kept as they are. Long ones scroll. */
export default function PlainText({ children, label }: { children: string; label?: string }) {
  return (
    <Box
      component="pre"
      tabIndex={0}
      aria-label={label}
      sx={{ m: 0, p: 1.5, maxHeight: '50vh', overflow: 'auto', borderRadius: 1, bgcolor: 'action.hover', fontSize: 'body2.fontSize', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
    >
      {children}
    </Box>
  );
}
