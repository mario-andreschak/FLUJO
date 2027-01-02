'use client';

import { useId, useState } from 'react';
import minBy from 'lodash/minBy';
import { Button, Collapse, Stack, Typography } from '@mui/material';
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded';
import { CutText } from '@/frontend/components/ui';
import { useAllowance } from '@/frontend/contexts/AllowanceContext';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { allowanceLevel, tightestLimit } from '@/shared/types/model/allowance';
import AllowanceBar, { useAllowanceOf, type AllowanceOf } from './AllowanceBar';
import { useAllowanceWords } from './allowanceWords';

/** The names of the AIs and the least that one of their accounts has left, in one line. A click opens the rest. */
export default function AllowanceLine(of: AllowanceOf) {
  const { t, formatList, formatNumber } = useI18n();
  const { loading, now } = useAllowance();
  const { rows, accounts } = useAllowanceOf(of);
  const { accountKey, accountName, stateOf } = useAllowanceWords(accounts, now);
  const [isOpen, setIsOpen] = useState(false);
  const moreId = useId();

  const names = formatList(rows.flatMap(({ modelName }) => modelName ?? []));
  const tightest = minBy(accounts, (account) => tightestLimit(account)?.remainingPercent ?? Infinity);
  if (!tightest) return names ? <CutText component="p" variant="body2" color="textSecondary">{names}</CutText> : null;
  const percent = tightestLimit(tightest)?.remainingPercent ?? null;
  const left = percent === null
    ? (loading ? t('models.allowance.checking') : stateOf(tightest))
    : t('models.allowance.remaining', { percent: formatNumber(percent, { maximumFractionDigits: 0 }) });
  return (
    <div>
      <Button
        onClick={() => setIsOpen(!isOpen)}
        aria-expanded={isOpen}
        aria-controls={moreId}
        aria-label={`${names || accountName(tightest)} · ${left}`}
        sx={{ width: 'calc(100% + 16px)', minWidth: 0, mx: -1, px: 1, py: 0, gap: 1, justifyContent: 'space-between', color: 'text.secondary', textTransform: 'none' }}
      >
        <CutText variant="body2">{names || accountName(tightest)}</CutText>
        <Stack component="span" direction="row" spacing={0.5} sx={{ flexShrink: 0, alignItems: 'center' }}>
          <Typography component="span" variant="body2" color={percent !== null && allowanceLevel(percent) === 'critical' ? 'error' : undefined}>{left}</Typography>
          <ExpandMoreRounded fontSize="small" sx={{ transform: isOpen ? 'rotate(180deg)' : undefined }} />
        </Stack>
      </Button>
      <Collapse in={isOpen} id={moreId} unmountOnExit><AllowanceBar {...of} opened={accountKey(tightest)} /></Collapse>
    </div>
  );
}
