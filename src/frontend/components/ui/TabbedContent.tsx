"use client";

import React, { useId } from 'react';
import { Box, MenuItem, Tab, Tabs, useMediaQuery, useTheme } from '@mui/material';
import Field from './Field';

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

/** The parts of one page in one line, or in one choice field where that line would not fit. */
export default function TabbedContent<Key extends string>({ label, tabs, selected, onSelect, action, children }: TabbedContentProps<Key>) {
  const id = useId();
  const isPhone = useMediaQuery(useTheme().breakpoints.down('sm'), { noSsr: true });
  return (
    <>
      <Box data-tabs sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, pb: 1, borderBottom: 1, borderColor: 'divider' }}>
        {isPhone ? (
          <Field
            select
            isLabelHidden
            label={label}
            size="small"
            value={selected}
            onChange={(event) => onSelect(event.target.value as Key)}
            sx={{ flex: 1, minWidth: 0 }}
          >
            {tabs.map((tab) => <MenuItem key={tab.key} value={tab.key}>{tab.label}</MenuItem>)}
          </Field>
        ) : (
          <Tabs
            value={selected}
            onChange={(_event, key: Key) => onSelect(key)}
            aria-label={label}
            variant="scrollable"
            scrollButtons="auto"
            sx={{
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              '& .MuiTabs-list': { gap: 0.5 },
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
        {action}
      </Box>
      <Box
        role="tabpanel"
        id={`${id}-panel`}
        aria-label={isPhone ? label : undefined}
        aria-labelledby={isPhone ? undefined : `${id}-${selected}`}
        sx={{ minWidth: 0 }}
      >
        {children}
      </Box>
    </>
  );
}
