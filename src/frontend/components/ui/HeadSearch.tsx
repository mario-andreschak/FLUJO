"use client";

import SearchRounded from '@mui/icons-material/SearchRounded';
import { InputAdornment, TextField } from '@mui/material';
import { ForOneself } from '@/frontend/access/LookOnly';
import Said from './Said';

/** The search of a whole page, in its head. */
export default function HeadSearch({ label, typed, onTyped, says }: {
  label: string;
  typed: string;
  onTyped: (typed: string) => void;
  /** What it found, for screen readers. */
  says: string | undefined;
}) {
  return (
    <ForOneself>
      <TextField
        type="search"
        value={typed}
        onChange={({ target }) => onTyped(target.value)}
        onKeyDown={({ key }) => { if (key === 'Escape') onTyped(''); }}
        placeholder={label}
        slotProps={{
          htmlInput: { 'aria-label': label },
          input: { startAdornment: <InputAdornment position="start"><SearchRounded fontSize="small" /></InputAdornment> },
        }}
        sx={{ width: { xs: 'calc(100vw - 32px)', sm: 240 }, maxWidth: '100%' }}
      />
      <Said>{says}</Said>
    </ForOneself>
  );
}
