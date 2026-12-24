"use client";

import React, { useId, useState } from 'react';
import Link from 'next/link';
import MoreHorizRounded from '@mui/icons-material/MoreHorizRounded';
import { IconButton, Menu, MenuItem } from '@mui/material';

export type MoreMenuItem = { key: string; label: React.ReactNode } & (
  | { href: string; onSelect?: never }
  | { href?: never; onSelect: () => void }
);

export interface MoreMenuProps {
  /** Names the thing the actions are for, such as "More for Weekly report". */
  label: string;
  /** Leave out what cannot be done now. */
  items: MoreMenuItem[];
}

export default function MoreMenu({ label, items }: MoreMenuProps) {
  const id = useId();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const open = anchor !== null;
  if (items.length === 0) return null;
  return (
    <>
      <IconButton
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={(event) => setAnchor(event.currentTarget)}
      >
        <MoreHorizRounded fontSize="small" />
      </IconButton>
      <Menu id={id} anchorEl={anchor} open={open} onClose={() => setAnchor(null)} slotProps={{ list: { 'aria-label': label } }}>
        {items.map((item) => (
          <MenuItem
            key={item.key}
            {...(item.href ? { component: Link, href: item.href } : {})}
            onClick={() => {
              setAnchor(null);
              item.onSelect?.();
            }}
            sx={{ whiteSpace: 'normal' }}
          >
            {item.label}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
