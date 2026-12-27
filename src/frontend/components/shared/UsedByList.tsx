'use client';

import { ItemRow, LongList, Section } from '@/frontend/components/ui';
import { whereUsedHref, type WhereUsedRef } from '@/utils/shared/whereUsed';

/** Everything that uses one thing, each as the same kind of row that names it elsewhere. */
export default function UsedByList({ refs, title }: { refs: readonly WhereUsedRef[]; title: string; unused?: string }) {
  const known = refs.filter(({ id }) => id);
  if (!known.length) return null;
  return (
    <Section title={title}>
      <LongList items={known} itemKey={({ kind, id }) => `${kind}:${id}`} first={5}>
        {ref => <ItemRow href={whereUsedHref(ref)} primary={ref.name} />}
      </LongList>
    </Section>
  );
}
