"use client";

import React, { useId, useState } from 'react';
import Link from 'next/link';
import MoreHorizRounded from '@mui/icons-material/MoreHorizRounded';
import { IconButton, Menu, MenuItem, Typography } from '@mui/material';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import QuietButton from './QuietButton';

export type MoreMenuItem = { key: string; label: React.ReactNode } & (
  | { href: string; onSelect?: never; why?: never }
  /** Is not there for somebody who may only look, except where it `onlyLooks`. */
  | { href?: never; onSelect: (menuButton?: HTMLElement) => void; onlyLooks?: boolean; why?: never }
  /** Off, with the reason below it. */
  | { href?: never; onSelect?: never; why: string }
);

const STANDARD_ORDER = new Map([
  ['star', 0], ['pin', 0], ['unpin', 0], ['folder', 1], ['duplicate', 2],
  ['share', 3], ['save', 3], ['copy', 3], ['link', 4], ['delete', 5],
]);

/** Page-specific actions come first; the actions shared by every kind always follow in the same order. */
export function inMoreMenuOrder<T extends { key: string }>(items: readonly T[]): T[] {
  const own = items.filter(({ key }) => !STANDARD_ORDER.has(key));
  const shared = items.filter(({ key }) => STANDARD_ORDER.has(key))
    .sort((left, right) => STANDARD_ORDER.get(left.key)! - STANDARD_ORDER.get(right.key)!);
  return [...own, ...shared];
}

export interface MoreMenuProps {
  /** Names the thing the actions are for, such as "More for Weekly report". */
  label: string;
  /** Stands on the button where three dots would not say enough. */
  text?: string;
  /** Leave out what makes no sense now. What the person could have by a change elsewhere says `why` it is off. */
  items: MoreMenuItem[];
}

/** What the person can choose here. */
export function useOffered(items: readonly MoreMenuItem[]): readonly MoreMenuItem[] {
  const isLookOnly = useIsLookOnly();
  return isLookOnly ? items.filter((item) => item.onSelect === undefined || item.onlyLooks) : items;
}

/** An open menu keeps its entries, so that none moves away under the pointer. New ones are there the next time. */
export default function MoreMenu({ label, text, items: all }: MoreMenuProps) {
  const items = useOffered(inMoreMenuOrder(all));
  const id = useId();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [openedWith, setOpenedWith] = useState(items);
  const open = anchor !== null;
  if (items.length === 0) return null;
  const button = {
    'aria-label': label,
    'aria-haspopup': 'menu',
    'aria-expanded': open,
    'aria-controls': open ? id : undefined,
    onClick: (event: React.MouseEvent<HTMLElement>) => {
      setOpenedWith(items);
      setAnchor(event.currentTarget);
    },
  } as const;
  return (
    <>
      {text ? <QuietButton size="small" {...button} sx={{ flexShrink: 0, ml: -1.25, whiteSpace: 'nowrap' }}>{text}</QuietButton> : <IconButton {...button}><MoreHorizRounded fontSize="small" /></IconButton>}
      <Menu id={id} anchorEl={anchor} open={open} onClose={() => setAnchor(null)} slotProps={{ list: { 'aria-label': label, disabledItemsFocusable: true } }}>
        {openedWith.map((was) => items.find(({ key }) => key === was.key) ?? was).map((item) => (item.why === undefined ? (
          <MenuItem
            key={item.key}
            {...(item.href ? { component: Link, href: item.href } : {})}
            onClick={() => {
              setAnchor(null);
              item.onSelect?.(anchor ?? undefined);
            }}
            sx={{ whiteSpace: 'normal' }}
          >
            {item.label}
          </MenuItem>
        ) : (
          <MenuItem key={item.key} aria-disabled="true" disableRipple sx={{ display: 'block', whiteSpace: 'normal', maxWidth: 320, cursor: 'default' }}>
            <Typography component="div" color="textDisabled">{item.label}</Typography>
            <Typography component="div" variant="body2" color="textSecondary">{item.why}</Typography>
          </MenuItem>
        )))}
      </Menu>
    </>
  );
}
