"use client";

import React, { useId } from 'react';
import { Box, Tab, Tabs } from '@mui/material';

export interface TabbedContentProps<Key extends string> {
  /** What the tabs choose from, for a screen reader. */
  label: string;
  tabs: readonly { key: Key; label: React.ReactNode }[];
  selected: Key;
  onSelect: (key: Key) => void;
  /** Quiet, at the end of the row. */
  action?: React.ReactNode;
  children: React.ReactNode;
}

/** The parts of one page as a row of quiet buttons. The row wraps, so no part hides at the edge of a phone. */
export default function TabbedContent<Key extends string>({ label, tabs, selected, onSelect, action, children }: TabbedContentProps<Key>) {
  const id = useId();
  return (
    <>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1, pb: 1, borderBottom: 1, borderColor: 'divider' }}>
        <Tabs
          value={selected}
          onChange={(_event, key: Key) => onSelect(key)}
          aria-label={label}
          sx={{
            flex: 1,
            minWidth: 'min(100%, 220px)',
            minHeight: 0,
            '& .MuiTabs-list': { flexWrap: 'wrap', gap: 0.5 },
            '& .MuiTabs-indicator': { display: 'none' },
            '& .MuiTab-root': { minWidth: 0, maxWidth: '100%', px: { xs: 1, sm: 1.5 }, py: 0.75, borderRadius: 1 },
            '& .MuiTab-root:hover': { bgcolor: 'action.hover' },
            '& .MuiTab-root.Mui-selected': { bgcolor: 'action.selected' },
          }}
        >
          {tabs.map((tab) => (
            <Tab key={tab.key} value={tab.key} label={tab.label} id={`${id}-${tab.key}`} aria-controls={`${id}-panel`} />
          ))}
        </Tabs>
        {action}
      </Box>
      <Box role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${selected}`} sx={{ minWidth: 0 }}>
        {children}
      </Box>
    </>
  );
}
