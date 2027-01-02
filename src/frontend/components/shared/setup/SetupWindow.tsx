'use client';

import { useEffectEvent, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Alert, Box, ButtonBase, MenuItem, Stack, Typography } from '@mui/material';
import { ForOneself } from '@/frontend/access/LookOnly';
import { Field, HeadingAbove, MainButton, QuietButton, Sheet, useRowOrField } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { WithControls } from './controls';

export interface SetupPart {
  key: string;
  label: string;
  icon: ReactNode;
  content: ReactNode;
}

/** What ends the window where closing is not enough, such as in a form that is saved at the end. */
export interface SetupFinish {
  label: string;
  /** Something new is being made, so Next leads through the parts and this button waits at the end. */
  isNew?: boolean;
  isBusy?: boolean;
  /** What FLUJO still needs to know, said once the person tried to finish. */
  missing?: string;
  /** Finishes, or answers with the part where something is missing, which is then shown. */
  onFinish: () => string | undefined;
}

/** A part counts as the one being read once its heading is this near to the top. */
const NEAR_THE_TOP = 48;

interface SetupPagesProps {
  parts: readonly SetupPart[];
  /** The part that is shown first. */
  start?: string;
  /** What did not work. It stays in view, above the buttons. */
  note?: ReactNode;
  finish?: SetupFinish;
  onClose: () => void;
}

/**
 * Everything about one thing on one page that scrolls, with a big button for each part, and Next and Back to walk through them.
 * Where the big buttons have no room side by side, one choice field leads to the parts.
 */
export default function SetupWindow({ title, isOpen = true, ...pages }: SetupPagesProps & {
  title: ReactNode;
  /** `false` while it goes away. */
  isOpen?: boolean;
}) {
  return (
    <Sheet open={isOpen} width="md" isFilled title={title} onClose={pages.onClose}>
      <WithControls>
        <Box inert={!isOpen} sx={{ height: '100%' }}><SetupPages {...pages} /></Box>
      </WithControls>
    </Sheet>
  );
}

/** A part of its own, because what stands in a window comes into the page after the window, and is new each time it opens. */
function SetupPages({ parts, start, note, finish, onClose }: SetupPagesProps) {
  const { t } = useI18n();
  const id = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const jumped = useRef(false);
  const [read, setRead] = useState(start);
  const [isAsked, setAsked] = useState(false);
  const at = Math.max(0, parts.findIndex(({ key }) => key === read));
  const { place, isField } = useRowOrField(parts.map(({ label }) => label).join('\n'), '[data-big-buttons]');

  const placeIn = (box: HTMLElement) => [...box.querySelectorAll<HTMLElement>('[data-setup-part]')];
  const scrollTo = (index: number) => {
    const box = scroller.current;
    const part = box && placeIn(box)[index];
    if (!part) return;
    const before = box.scrollTop;
    box.scrollTop = part.offsetTop;
    jumped.current = box.scrollTop !== before;
  };
  const show = (index: number) => {
    scrollTo(index);
    setRead(parts[index].key);
  };
  const begin = useEffectEvent(() => scrollTo(at));
  useLayoutEffect(() => begin(), []);
  const follow = (box: HTMLElement) => {
    // The last parts can be too short to reach the top, so a chosen one stays chosen until the person scrolls.
    if (jumped.current) { jumped.current = false; return; }
    const isAtEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 1 && box.scrollTop > 0;
    const passed = placeIn(box).filter(part => part.offsetTop <= box.scrollTop + NEAR_THE_TOP).length;
    setRead(parts[isAtEnd ? parts.length - 1 : Math.max(0, passed - 1)]?.key);
  };
  const isLast = at === parts.length - 1;
  const goesOn = finish?.isNew === true && !isLast;
  const end = () => {
    setAsked(true);
    const missing = finish?.onFinish();
    const index = parts.findIndex(({ key }) => key === missing);
    if (index >= 0) show(index);
  };
  const problem = isAsked && finish?.missing && <Alert severity="error">{finish.missing}</Alert>;
  const form = finish ? { component: 'form', noValidate: true, onSubmit: (event: FormEvent) => {
    event.preventDefault();
    if (goesOn) show(at + 1);
    else end();
  } } : {};

  return (
    <Box {...form} sx={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      {parts.length > 1 && (
        <Box component="nav" aria-label={t('setup.parts')} sx={{ flexShrink: 0, p: 1, borderBottom: 1, borderColor: 'divider', bgcolor: 'background.paper' }}>
          <Box ref={place} sx={{ minWidth: 0 }}>
            {isField ? (
              <ForOneself>
                <Field select isLabelHidden fullWidth size="small" label={t('setup.parts')} value={parts[at].key} onChange={event => show(parts.findIndex(({ key }) => key === event.target.value))}>
                  {parts.map(({ key, label }) => <MenuItem key={key} value={key}>{label}</MenuItem>)}
                </Field>
              </ForOneself>
            ) : (
              <Box data-big-buttons sx={{ display: 'grid', gridAutoFlow: 'column', gridAutoColumns: 'minmax(min-content, 1fr)', gap: 0.5 }}>
                {parts.map(({ key, label, icon }, index) => {
                  const isRead = index === at;
                  return (
                    <ButtonBase
                      key={key}
                      type="button"
                      aria-current={isRead ? 'step' : undefined}
                      onClick={() => show(index)}
                      sx={{
                        flexDirection: 'column',
                        gap: 0.5,
                        minWidth: 96,
                        minHeight: 68,
                        px: 1,
                        py: 1,
                        borderRadius: 1,
                        border: 1,
                        borderColor: isRead ? 'primary.main' : 'transparent',
                        bgcolor: isRead ? 'action.selected' : undefined,
                        color: isRead ? 'text.primary' : 'text.secondary',
                        '&:hover': { bgcolor: isRead ? undefined : 'action.hover', color: 'text.primary' },
                        '&:focus-visible': { outlineOffset: -2 },
                      }}
                    >
                      <Box component="span" aria-hidden sx={{ display: 'flex', color: isRead ? 'primary.main' : undefined }}>{icon}</Box>
                      <Typography component="span" variant="body2" sx={{ fontWeight: isRead ? 600 : undefined, textAlign: 'center' }}>{label}</Typography>
                    </ButtonBase>
                  );
                })}
              </Box>
            )}
          </Box>
        </Box>
      )}
      <Box
        ref={scroller}
        onScroll={event => follow(event.currentTarget)}
        sx={{ position: 'relative', flex: 1, minHeight: 0, overflowY: 'auto', px: { xs: 2, sm: 3 } }}
      >
        {parts.map(({ key, label, icon, content }, index) => (
          <Box
            key={key}
            component="section"
            data-setup-part={key}
            aria-labelledby={`${id}-${key}`}
            sx={{ py: 3, borderTop: index > 0 ? 1 : 0, borderColor: 'divider' }}
          >
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 2 }}>
              <Box aria-hidden sx={{ display: 'flex', color: 'text.secondary' }}>{icon}</Box>
              <Typography id={`${id}-${key}`} component="h3" variant="h3">{label}</Typography>
            </Stack>
            <HeadingAbove value={label}>{content}</HeadingAbove>
          </Box>
        ))}
      </Box>
      {(note || problem) && <Stack spacing={1} sx={{ flexShrink: 0, px: 2, pt: 1.5, borderTop: 1, borderColor: 'divider' }}>{problem}{note}</Stack>}
      <Stack direction="row" spacing={1} sx={{ flexShrink: 0, alignItems: 'center', justifyContent: 'flex-end', px: 2, py: 1.5, borderTop: note || problem ? 0 : 1, borderColor: 'divider' }}>
        {parts.length > 1 && <QuietButton type="button" disabled={at === 0} onClick={() => show(at - 1)}>{t('common.back')}</QuietButton>}
        {parts.length > 1 && !finish?.isNew && <QuietButton type="button" disabled={isLast} onClick={() => show(at + 1)}>{t('common.next')}</QuietButton>}
        {goesOn && <QuietButton type="button" disabled={finish.isBusy} onClick={end}>{finish.label}</QuietButton>}
        {goesOn && <MainButton type="submit">{t('common.next')}</MainButton>}
        {finish && !goesOn && <MainButton type="submit" loading={finish.isBusy}>{finish.label}</MainButton>}
        {!finish && <MainButton onClick={onClose}>{t('setup.done')}</MainButton>}
      </Stack>
    </Box>
  );
}
