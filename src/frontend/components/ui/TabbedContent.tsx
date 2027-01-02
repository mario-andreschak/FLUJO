"use client";

import React, { useId } from 'react';
import { Box, MenuItem, Tab, Tabs, useMediaQuery, useTheme } from '@mui/material';
import { ForOneself } from '@/frontend/access/LookOnly';
import Field from './Field';
import { useRowOrField } from './useRowOrField';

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

/** The parts of one page in one line, or in one choice field on a phone and where that line would not fit. */
export default function TabbedContent<Key extends string>({ label, tabs, selected, onSelect, action, children }: TabbedContentProps<Key>) {
  const id = useId();
  const isPhone = useMediaQuery(useTheme().breakpoints.down('sm'), { noSsr: true });
  const { place, isField } = useRowOrField(tabs.map((tab) => tab.label).join('\n'), '[role="tablist"]', isPhone);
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
