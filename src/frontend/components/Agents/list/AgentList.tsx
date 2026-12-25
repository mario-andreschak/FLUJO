'use client';

import { useMemo } from 'react';
import { Typography } from '@mui/material';
import { GrowingList } from '@/frontend/components/ui';
import type { AgentItem, AgentSection } from './agentItems';
import ListRow from './ListRow';

type Line = { heading: string } | { item: AgentItem };

export interface AgentListProps {
  sections: readonly AgentSection[];
  at: number;
  openId?: string;
  /** Set while the person chooses several. */
  chosen?: ReadonlySet<string>;
  hrefOf: (id: string) => string;
  onSelect: (id: string) => void;
  onGoOn: (id: string) => void;
}

export default function AgentList({ sections, at, openId, chosen, hrefOf, onSelect, onGoOn }: AgentListProps) {
  const lines = useMemo<Line[]>(() => sections.flatMap(({ title, items }) => [
    ...(title === undefined ? [] : [{ heading: title }]),
    ...items.map(item => ({ item })),
  ]), [sections]);

  return (
    <GrowingList items={lines} atLeast={lines.findIndex(line => 'item' in line && line.item.id === openId)}>
      {line => ('heading' in line ? (
        <li key={`heading:${line.heading}`}>
          <Typography component="h2" variant="body2" color="textSecondary" sx={{ fontWeight: 570, px: 2, pt: 2, pb: 0.5, overflowWrap: 'anywhere' }}>
            {line.heading}
          </Typography>
        </li>
      ) : (
        <ListRow
          key={line.item.id}
          item={line.item}
          at={at}
          href={hrefOf(line.item.id)}
          isOpen={line.item.id === openId}
          isChosen={chosen?.has(line.item.id)}
          onSelect={() => onSelect(line.item.id)}
          onGoOn={() => onGoOn(line.item.id)}
        />
      ))}
    </GrowingList>
  );
}
