import { CircularProgress } from '@mui/material';
import { lazyOptional } from '@/frontend/lazy';

/** The view of an app and what it needs to talk with the app come when one opens. */
export const McpAppFrame = lazyOptional(() => import('./McpAppFrame'), {
  name: 'McpAppFrame',
  fallback: () => <CircularProgress size={20} sx={{ m: 2 }} />,
});
