'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Link as TextLink, Stack, Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { whereUsedHref, type WhereUsedRef } from '@/utils/shared/whereUsed';

const AT_FIRST = 5;

/** Everything that uses one thing, each a way to it. */
export default function UsedByList({ refs, title, unused }: { refs: readonly WhereUsedRef[]; title: string; unused?: string }) {
  const { t } = useI18n();
  const [isWhole, setIsWhole] = useState(false);
  const known = refs.filter(({ id }) => id);
  if (!known.length) return <Typography variant="body2" color="textSecondary">{refs.length || unused === undefined ? title : unused}</Typography>;
  return (
    <div>
      <Typography component="h4" sx={{ fontWeight: 570 }}>{title}</Typography>
      <Stack component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {(isWhole ? known : known.slice(0, AT_FIRST)).map(ref => (
          <li key={`${ref.kind}:${ref.id}`}>
            <TextLink component={Link} href={whereUsedHref(ref)} sx={{ display: 'inline-block', py: 0.5, overflowWrap: 'anywhere' }}>{ref.name}</TextLink>
          </li>
        ))}
      </Stack>
      {!isWhole && known.length > AT_FIRST && (
        <QuietButton size="small" onClick={() => setIsWhole(true)}>{t('ui.showAll', { count: known.length })}</QuietButton>
      )}
    </div>
  );
}
