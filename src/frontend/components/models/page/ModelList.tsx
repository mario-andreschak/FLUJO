'use client';

import { useMemo, useRef } from 'react';
import { Box, Typography } from '@mui/material';
import { LongList } from '@/frontend/components/ui';
import { useFocusRow } from '@/frontend/hooks/useFocusRow';
import type { Model } from '@/shared/types/model';
import type { ModelChanges } from '@/shared/types/model/changes';
import { distinctModelNames } from '@/utils/shared/distinctNames';
import { connectionOf } from '@/shared/types/model/connection';
import { nameOfModel, neighbourOf, placedNextTo, type ModelSection } from './modelOrder';
import ModelRow, { type Side } from './ModelRow';
import type { ModelState } from './modelState';

type Entry = { heading: string } | { model: Model };

export interface ModelListProps {
  sections: readonly ModelSection[];
  /** All of them in their saved order, also those a search hides. */
  models: readonly Model[];
  openId?: string;
  /** The one that answers new chats. */
  answererId?: string;
  /** The row that gets the focus as soon as it is there, after the one in use went away or came back. */
  focusId?: string;
  onFocused: () => void;
  /** Set while the person chooses several. */
  chosen?: ReadonlySet<string>;
  stateOf: (model: Model) => ModelState | undefined;
  /** Every row shares the same connection, which is written above the list. */
  hideConnectionLine?: boolean;
  hrefOf: (model: Model) => string;
  /** The list stands in the person's own order, so it can be changed here. */
  canMove: boolean;
  onSelect: (model: Model) => void;
  onRepair: (model: Model, state: ModelState) => void;
  onMove: (model: Model, changes: ModelChanges) => void;
}

export default function ModelList({
  sections, models, openId, answererId, focusId, onFocused, chosen, stateOf, hideConnectionLine, hrefOf, canMove, onSelect, onRepair, onMove,
}: ModelListProps) {
  const dragged = useRef<Model>(undefined);
  const list = useRef<HTMLDivElement>(null);
  const names = useMemo(() => distinctModelNames(models), [models]);
  const entries = useMemo<Entry[]>(() => sections.flatMap(({ title, models: items }) => [
    ...(title === undefined ? [] : [{ heading: title }]),
    ...items.map(model => ({ model })),
  ]), [sections]);

  useFocusRow(list, { attribute: 'data-model-id', focusId, onFocused, shown: sections });

  const put = (moved: Model | undefined, target: Model | undefined, side: Side) => {
    if (moved && target && moved.id !== target.id) onMove(moved, placedNextTo(models, moved, target, side));
  };

  return (
    <Box ref={list}>
      <LongList main items={entries} itemKey={entry => ('heading' in entry ? `heading:${entry.heading}` : entry.model.id)} atLeast={entries.findIndex(entry => 'model' in entry && entry.model.id === openId)}>
        {entry => {
          if ('heading' in entry) {
            return (
              <Typography component="h2" variant="body2" color="textSecondary" sx={{ fontWeight: 570, px: 2, pt: 2, pb: 0.5, overflowWrap: 'anywhere' }}>
                {entry.heading}
              </Typography>
            );
          }
          const { model } = entry;
          const state = stateOf(model);
          return (
            <ModelRow
              model={model}
              name={names.get(model.id) ?? nameOfModel(model)}
              answersNewChats={model.id === answererId}
              connection={connectionOf(model, models)}
              state={state}
              hideConnectionLine={hideConnectionLine}
              href={hrefOf(model)}
              isOpen={model.id === openId}
              isChosen={chosen?.has(model.id)}
              onSelect={() => onSelect(model)}
              onRepair={() => { if (state) onRepair(model, state); }}
              moving={canMove && !chosen ? {
                onDrag: () => { dragged.current = model; },
                onDrop: side => put(dragged.current, model, side),
                onStep: direction => put(model, neighbourOf(sections, model, direction), direction < 0 ? 'above' : 'below'),
              } : undefined}
            />
          );
        }}
      </LongList>
    </Box>
  );
}
