'use client';

import { createContext, useContext, useId, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Box, Collapse, Stack, Typography } from '@mui/material';
import { CutText, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';

const AT_FIRST = 5;

/** Room for a list that is still being read, so what stands below it does not jump away under the pointer. */
export const roomFor = (count: number): string => `${Math.min(count, AT_FIRST) * 4.5}rem`;

/** Where there is room, what a row opens stands beside the list instead of inside it. */
export const BesideTheList = createContext<HTMLElement | null>(null);

export interface AbilityItem {
  id: string;
  name: string;
  about?: string;
  /** Made when the person opens it. */
  body?: () => ReactNode;
}

function AbilityRow({ item: { name, about, body }, action, isOpen, onToggle }: {
  item: AbilityItem;
  action: string;
  isOpen: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const beside = useContext(BesideTheList);
  const content = body && isOpen && beside && createPortal(
    <section id={`${id}-body`} aria-labelledby={`${id}-name`}>
      <Typography component="h4" sx={{ fontWeight: 570, mb: 1.5, overflowWrap: 'anywhere' }}>{name}</Typography>
      {body()}
    </section>,
    beside,
  );
  return (
    <Box component="li" sx={{ ...(content ? { bgcolor: 'action.selected', px: 1, mx: -1, borderRadius: 1 } : {}), py: 1, borderTop: 1, borderColor: 'divider', '&:first-of-type': { borderTop: 0 } }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography id={`${id}-name`} sx={{ overflowWrap: 'anywhere' }}>{name}</Typography>
          {about && (isOpen
            ? <Typography variant="body2" color="textSecondary" sx={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>{about}</Typography>
            : <CutText variant="body2" color="textSecondary" lines={2}>{about}</CutText>)}
        </Box>
        {body && (
          <QuietButton
            size="small"
            aria-expanded={isOpen}
            aria-controls={`${id}-body`}
            aria-label={`${isOpen ? t('ui.close') : action}: ${name}`}
            onClick={onToggle}
          >
            {isOpen ? t('ui.close') : action}
          </QuietButton>
        )}
      </Stack>
      {content}
      {body && !beside && (
        <Collapse in={isOpen} id={`${id}-body`} timeout={150} unmountOnExit>
          <Box sx={{ pt: 1.5, pb: 1 }}>{body()}</Box>
        </Collapse>
      )}
    </Box>
  );
}

/** One kind of thing an app can do or has. The first ones show, the rest on demand. */
export default function AbilityList({ title, items, action, openId, onOpen }: {
  title: string;
  items: readonly AbilityItem[];
  /** What the button of a row says, such as "Try". */
  action: string;
  openId?: string;
  onOpen: (id: string | undefined) => void;
}) {
  const { t } = useI18n();
  const [showsAll, setShowsAll] = useState(false);
  const titleId = useId();
  if (!items.length) return null;
  const isAll = showsAll || items.length <= AT_FIRST || items.findIndex(({ id }) => id === openId) >= AT_FIRST;
  return (
    <section aria-labelledby={titleId}>
      <Typography id={titleId} component="h4" variant="body2" color="textSecondary" sx={{ fontWeight: 570 }}>{title}</Typography>
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {(isAll ? items : items.slice(0, AT_FIRST)).map(item => (
          <AbilityRow
            key={item.id}
            item={item}
            action={action}
            isOpen={item.id === openId}
            onToggle={() => onOpen(item.id === openId ? undefined : item.id)}
          />
        ))}
      </Box>
      {!isAll && <QuietButton size="small" sx={{ ml: -1.25 }} onClick={() => setShowsAll(true)}>{t('ui.showAll', { count: items.length })}</QuietButton>}
    </section>
  );
}
