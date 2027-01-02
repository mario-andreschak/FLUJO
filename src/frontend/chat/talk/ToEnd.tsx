'use client';

import { useState, type ComponentProps, type MouseEvent } from 'react';
import { Menu, MenuItem } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import type { TranslationKey } from '@/frontend/i18n';
import styles from './ReadingColumn.module.css';

const LONG_PRESS = 500;

/** The button that leads to the end. Pressed long, or with the right button, it offers other places. */
export function ToEnd({ places, onClick, ...button }: Omit<ComponentProps<'button'>, 'type'> & {
  places: ReadonlyArray<{ name: TranslationKey; go: () => void }>;
}) {
  const { t } = useI18n();
  const [pressed, setPressed] = useState<HTMLElement>();
  const [anchor, setAnchor] = useState<HTMLElement>();
  const open = (at: HTMLElement) => {
    setPressed(undefined);
    setAnchor(at);
  };
  useTimeout(() => { if (pressed) open(pressed); }, pressed ? LONG_PRESS : null);
  const letGo = () => setPressed(undefined);
  return (
    <>
      <button
        {...button}
        type="button"
        className={styles.toEnd}
        aria-haspopup="menu"
        onPointerDown={event => setPressed(event.currentTarget)}
        onPointerUp={letGo}
        onPointerLeave={letGo}
        onPointerCancel={letGo}
        onContextMenu={(event: MouseEvent<HTMLButtonElement>) => {
          event.preventDefault();
          open(event.currentTarget);
        }}
        onClick={event => { if (!anchor) onClick?.(event); }}
      />
      <Menu
        open={anchor !== undefined}
        anchorEl={anchor}
        onClose={() => setAnchor(undefined)}
        anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
        transformOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        slotProps={{ list: { dense: true } }}
      >
        {places.map(({ name, go }) => (
          <MenuItem
            key={name}
            onClick={() => {
              setAnchor(undefined);
              go();
            }}
          >
            {t(name)}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
