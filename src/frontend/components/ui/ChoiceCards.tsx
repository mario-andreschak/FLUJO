'use client';

import { useId, type ReactNode } from 'react';
import { Box, FormLabel, Radio, RadioGroup, Typography } from '@mui/material';

export interface ChoiceCard<Value extends string> {
  value: Value;
  label: string;
  /** One line that says what it means. */
  about?: string;
  icon?: ReactNode;
}

/** Room a card needs to stand beside the others. */
const CARD_WIDTH = 150;

/** One of a few ways, each with what it means, so nobody has to open a list to compare them. */
export default function ChoiceCards<Value extends string>({ label, value, options, onChange }: {
  label: string;
  value: Value;
  options: readonly ChoiceCard<Value>[];
  onChange: (value: Value) => void;
}) {
  const id = useId();
  const columns = options.length > 3 ? 2 : options.length;
  return (
    <Box sx={{ minWidth: 0, containerType: 'inline-size' }}>
      <FormLabel id={`${id}-label`} component="div" sx={{ mb: 0.75, color: 'text.primary', fontWeight: 570 }}>{label}</FormLabel>
      <RadioGroup
        aria-labelledby={`${id}-label`}
        value={value}
        onChange={event => {
          const chosen = options.find(option => option.value === event.target.value);
          if (chosen) onChange(chosen.value);
        }}
        sx={{ display: 'grid', gap: 1, [`@container (min-width: ${columns * CARD_WIDTH}px)`]: { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } }}
      >
        {options.map(option => {
          const isChosen = option.value === value;
          const names = `${id}-${option.value}`;
          return (
            <Box
              key={option.value}
              component="label"
              data-chosen={isChosen || undefined}
              sx={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 1,
                minWidth: 0,
                px: 1.25,
                py: 1,
                border: 1,
                borderColor: isChosen ? 'primary.main' : 'divider',
                borderRadius: 1,
                bgcolor: isChosen ? 'action.selected' : undefined,
                cursor: 'pointer',
                '&:not([data-chosen]):hover': { bgcolor: 'action.hover' },
                '&:has(.Mui-disabled)': { cursor: 'default' },
                '&:not([data-chosen]):has(.Mui-disabled):hover': { bgcolor: 'transparent' },
              }}
            >
              <Radio
                value={option.value}
                size="small"
                sx={{ p: 0, mt: '1px', '@media (pointer: coarse)': { minWidth: 0, minHeight: 0 } }}
                slotProps={{ input: { 'aria-labelledby': `${names}-name`, 'aria-describedby': option.about ? `${names}-about` : undefined } }}
              />
              <Box component="span" sx={{ minWidth: 0, flex: 1, overflowWrap: 'anywhere' }}>
                <Typography component="span" id={`${names}-name`} sx={{ display: 'block', fontWeight: 570 }}>{option.label}</Typography>
                {option.about && <Typography component="span" id={`${names}-about`} variant="body2" color="textSecondary" sx={{ display: 'block' }}>{option.about}</Typography>}
              </Box>
              {option.icon && <Box component="span" aria-hidden sx={{ display: 'flex', flexShrink: 0, color: isChosen ? 'primary.main' : 'text.secondary' }}>{option.icon}</Box>}
            </Box>
          );
        })}
      </RadioGroup>
    </Box>
  );
}
