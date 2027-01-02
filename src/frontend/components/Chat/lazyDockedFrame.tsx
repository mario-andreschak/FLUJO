import { CircularProgress } from '@mui/material';
import { lazyOptional } from '@/frontend/lazy';

/** The view of an app with a frame of its own, for the views that stand beside every page. */
export const McpAppFrame = lazyOptional(() => import('./DockedAppFrame'), {
  name: 'DockedAppFrame',
  fallback: () => <CircularProgress size={20} sx={{ m: 2 }} />,
});
