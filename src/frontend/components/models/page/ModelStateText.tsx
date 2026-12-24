'use client';

import { Box, LinearProgress, Typography } from '@mui/material';
import { useStateText, type ModelState } from './modelState';

const IS_WRONG: ReadonlySet<ModelState['kind']> = new Set(['signedOut', 'noKey', 'fails']);

/** What is left of the plan, or what is wrong. */
export default function ModelStateText({ state }: { state: ModelState }) {
  const textOf = useStateText();
  return (
    <Box sx={{ textAlign: 'right' }}>
      <Typography component="span" variant="body2" color={IS_WRONG.has(state.kind) ? 'error' : 'textSecondary'} sx={{ display: 'block' }}>
        {textOf(state)}
      </Typography>
      {state.kind === 'left' && (
        <LinearProgress
          variant="determinate"
          value={state.percent}
          aria-hidden="true"
          sx={{ width: 120, height: 5, borderRadius: 1, ml: 'auto', mt: 0.75, bgcolor: 'action.selected' }}
        />
      )}
    </Box>
  );
}
