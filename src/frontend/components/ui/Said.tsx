import { Box } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { useDebouncedValue } from '@/frontend/hooks/timing';

/** Nobody types so slowly, and a sheet that just closed no longer keeps what is behind it from screen readers. */
const QUIET_MS = 700;

/**
 * A sentence for screen readers about what the eye sees by itself. It is spoken once, when nothing has changed for a
 * moment. Render it all the time, also without words: only what changes in a place that is already there is spoken.
 */
export default function Said({ children }: { children: string | undefined }) {
  return <Box component="span" role="status" sx={visuallyHidden}>{useDebouncedValue(children ?? '', QUIET_MS)}</Box>;
}
