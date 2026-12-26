import { Box } from '@mui/material';
import { lazyEssential } from '@/frontend/lazy';

/** The field for a text that names other things, for pages that show it only after a click. */
export const GlobalReferenceEditor = lazyEssential(() => import('./GlobalReferenceEditor'), {
  name: 'GlobalReferenceEditor',
  loading: () => <Box sx={{ height: 40 }} />,
});

export const PromptBuilder = lazyEssential(() => import('./PromptBuilder'), {
  name: 'PromptBuilder',
  loading: () => <Box sx={{ height: 260 }} />,
});
