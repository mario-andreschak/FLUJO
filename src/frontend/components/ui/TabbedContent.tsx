"use client";

import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { Box, MenuItem, Tab, Tabs, useMediaQuery, useTheme } from '@mui/material';
import { ForOneself } from '@/frontend/access/LookOnly';
import Field from './Field';

export interface TabbedContentProps<Key extends string> {
  /** What the tabs choose from, for a screen reader. */
  label: string;
  tabs: readonly { key: Key; label: string }[];
  selected: Key;
  onSelect: (key: Key) => void;
  /** Quiet, at the end of the row. */
  action?: React.ReactNode;
  children: React.ReactNode;
}

/** Whether a field stands in the place of the names: on a phone, and wherever they need more room side by side than they have. */
function useIsField(names: string) {
  const isPhone = useMediaQuery(useTheme().breakpoints.down('sm'), { noSsr: true });
  const place = useRef<HTMLDivElement>(null);
  const [line, setLine] = useState({ names, width: 0 });
  const [room, setRoom] = useState(0);
  const isField = isPhone || (line.names === names && line.width > room);
  useLayoutEffect(() => {
    const element = place.current;
    if (!element) return undefined;
    const row = element.querySelector('[role="tablist"]');
    const measure = () => {
      if (row) setLine({ names, width: row.scrollWidth });
      setRoom(element.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (row) observer.observe(row);
    return () => observer.disconnect();
  }, [names, isField]);
  return { place, isField };
}

/** The parts of one page in one line, or in one choice field where that line would not fit. */
export default function TabbedContent<Key extends string>({ label, tabs, selected, onSelect, action, children }: TabbedContentProps<Key>) {
  const id = useId();
  const { place, isField } = useIsField(tabs.map((tab) => tab.label).join('\n'));
  return (
    <>
      <Box data-tabs sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, pb: 1, borderBottom: 1, borderColor: 'divider' }}>
        <Box ref={place} sx={{ flex: 1, minWidth: 0 }}>
          {isField ? (
            <ForOneself>
              <Field
                select
                isLabelHidden
                label={label}
                size="small"
                value={selected}
                onChange={(event) => onSelect(event.target.value as Key)}
                sx={{ width: '100%', maxWidth: { sm: 320 } }}
              >
                {tabs.map((tab) => <MenuItem key={tab.key} value={tab.key}>{tab.label}</MenuItem>)}
              </Field>
            </ForOneself>
          ) : (
            <Tabs
              value={selected}
              onChange={(_event, key: Key) => onSelect(key)}
              aria-label={label}
              sx={{
                minHeight: 0,
                '& .MuiTabs-list': { gap: 0.5, width: 'max-content' },
                '& .MuiTabs-indicator': { display: 'none' },
                '& .MuiTab-root': { minWidth: 0, maxWidth: 'none', flex: 'none', px: { sm: 1, md: 1.5 }, py: 0.75, borderRadius: 1 },
                '& .MuiTab-root:hover': { bgcolor: 'action.hover' },
                '& .MuiTab-root.Mui-selected': { bgcolor: 'action.selected' },
              }}
            >
              {tabs.map((tab) => (
                <Tab key={tab.key} value={tab.key} label={tab.label} id={`${id}-${tab.key}`} aria-controls={`${id}-panel`} />
              ))}
            </Tabs>
          )}
        </Box>
        {action}
      </Box>
      <Box
        role="tabpanel"
        id={`${id}-panel`}
        aria-label={isField ? label : undefined}
        aria-labelledby={isField ? undefined : `${id}-${selected}`}
        sx={{ minWidth: 0 }}
      >
        {children}
      </Box>
    </>
  );
}
