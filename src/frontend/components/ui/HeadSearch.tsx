"use client";

import Field from './Field';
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
      <Field
        label={label}
        type="search"
        value={typed}
        onChange={({ target }) => onTyped(target.value)}
        onKeyDown={({ key }) => { if (key === 'Escape') onTyped(''); }}
        sx={{ width: { xs: 'calc(100vw - 32px)', sm: 240 }, maxWidth: '100%' }}
      />
      <Said>{says}</Said>
    </ForOneself>
  );
}
