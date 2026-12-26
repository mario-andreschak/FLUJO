'use client';

import { Box, Stack, Typography } from '@mui/material';
import type { MachineChangeValue } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { changedWords, type TextPart } from '@/frontend/utils/changedWords';
import { differingLines, fieldName, valueText } from './changeWords';

export const TEXT_BOX = {
  m: 0, p: 1, borderRadius: 1, bgcolor: 'action.hover', typography: 'body2', fontFamily: 'var(--font-geist-mono), ui-monospace, monospace', fontVariantLigatures: 'none',
  whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 320, overflow: 'auto',
} as const;

const Marked = ({ parts, as }: { parts: TextPart[]; as: 'del' | 'ins' }) => parts.map(({ text, isChanged }, index) => isChanged
  ? <Box key={index} component={as} sx={{ color: as === 'del' ? 'error.main' : 'success.main', textDecoration: as === 'del' ? 'line-through' : 'underline', textUnderlineOffset: 3 }}>{text}</Box>
  : text);

/** One value that differs: what it was and what it is now, with the words marked that are not in both. */
export default function ValueDifference({ value, labels }: { value: MachineChangeValue; labels?: readonly [before: string, after: string] }) {
  const { t } = useI18n();
  const shown = differingLines(value);
  const [before, after] = [shown.before, shown.after].map(text => valueText(text, t, value.field));
  const marked = value.before && value.after ? changedWords(before, after) : undefined;
  const [nameBefore, nameAfter] = labels ?? [t('machineChange.before'), t('machineChange.now')];
  const title = [value.step, fieldName(value.field, t)].filter(Boolean).join(' · ');
  return (
    <Box role="group" aria-label={title}>
      <Typography sx={{ fontWeight: 570, mb: 0.5, overflowWrap: 'anywhere' }}>{title}</Typography>
      <Stack spacing={1}>
        {([['before', nameBefore, before, 'del'], ['after', nameAfter, after, 'ins']] as const).map(([side, label, text, as]) => (
          <Box key={side} sx={{ minWidth: 0 }}>
            <Typography variant="body2" color="textSecondary">{label}</Typography>
            <Box component="pre" sx={TEXT_BOX}>{marked ? <Marked parts={marked[side]} as={as} /> : text}</Box>
          </Box>
        ))}
      </Stack>
    </Box>
  );
}
