import { Box } from '@mui/material';

/** Instructions or an answer, exactly as they were written. */
export default function WrittenText({ children }: { children: string }) {
  return <Box component="pre" sx={{ font: 'inherit', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', bgcolor: 'action.hover', borderRadius: 1, p: 2, my: 1 }}>{children}</Box>;
}
