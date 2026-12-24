'use client';

import Link from 'next/link';
import { Link as TextLink, Stack, Typography } from '@mui/material';
import { whereUsedHref, type WhereUsedRef } from '@/utils/shared/whereUsed';

/** Everything that uses one thing, each a way to it. */
export default function UsedByList({ refs, title, unused }: { refs: readonly WhereUsedRef[]; title: string; unused: string }) {
  if (!refs.length) return <Typography variant="body2" color="textSecondary">{unused}</Typography>;
  return (
    <div>
      <Typography component="h4" sx={{ fontWeight: 570 }}>{title}</Typography>
      <Stack component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {refs.map(ref => (
          <li key={`${ref.kind}:${ref.id}`}>
            <TextLink component={Link} href={whereUsedHref(ref)} sx={{ display: 'inline-block', py: 0.5, overflowWrap: 'anywhere' }}>{ref.name}</TextLink>
          </li>
        ))}
      </Stack>
    </div>
  );
}
