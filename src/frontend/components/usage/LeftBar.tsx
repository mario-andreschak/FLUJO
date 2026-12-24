import { LinearProgress } from '@mui/material';

/** What is left of a limit, beside the words that say it. */
export default function LeftBar({ percent }: { percent: number }) {
  return <LinearProgress variant="determinate" value={percent} aria-hidden="true" sx={{ height: 6, my: 1, bgcolor: 'action.hover' }} />;
}
