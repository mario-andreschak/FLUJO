'use client';

import React, { useEffect, useState } from 'react';
import { Alert, Box, CircularProgress, Stack, Typography } from '@mui/material';
import type { FleetProblem, MachineChangeDetail, MachineChangeValue, MachineChangeView } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import { FLEET_API, fleetRequest } from '@/frontend/components/Fleet/api';
import FleetProblemAlert from '@/frontend/components/Fleet/FleetProblemAlert';
import { MainButton, QuietButton, Sheet } from '@/frontend/components/ui';
import UndoRounded from '@mui/icons-material/UndoRounded';
import { changedItem, settingName } from '@/frontend/components/Fleet/settingNames';
import { changeLine, changeTime, differingLines, fieldName, valueText } from './changeWords';
import { machineChangeUndone, refreshMachineChanges } from './machineChanges';

const TEXT_BOX = {
  m: 0, p: 1, borderRadius: 1.5, bgcolor: 'action.hover', typography: 'caption', fontFamily: 'var(--font-geist-mono), ui-monospace, monospace', fontVariantLigatures: 'none',
  whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 320, overflow: 'auto',
} as const;

function ValueDifference({ value }: { value: MachineChangeValue }) {
  const { t } = useI18n();
  const shown = differingLines(value);
  const title = [value.step, fieldName(value.field, t)].filter(Boolean).join(' · ');
  return (
    <Box role="group" aria-label={title}>
      <Typography variant="body2" sx={{ fontWeight: 700, mb: 0.5, overflowWrap: 'anywhere' }}>{title}</Typography>
      <Stack spacing={1}>
        {([['machineChange.before', shown.before], ['machineChange.now', shown.after]] as const).map(([label, text]) => (
          <Box key={label} sx={{ minWidth: 0 }}>
            <Typography variant="caption" color="text.secondary">{t(label)}</Typography>
            <Box component="pre" sx={TEXT_BOX}>{valueText(text, t)}</Box>
          </Box>
        ))}
      </Stack>
    </Box>
  );
}

function lineColor(line: string): string {
  if (/^(diff |index |new file |deleted file |--- |\+\+\+ |@@)/.test(line)) return 'text.secondary';
  if (line.startsWith('+')) return 'success.main';
  return line.startsWith('-') ? 'error.main' : 'text.primary';
}

/** Neighbouring lines of one colour together, so a file with many thousand new lines stays quick to draw. */
function coloredBlocks(patch: string): Array<{ color: string; lines: string[] }> {
  const blocks: Array<{ color: string; lines: string[] }> = [];
  for (const line of patch.split('\n')) {
    const color = lineColor(line);
    const last = blocks.at(-1);
    if (last?.color === color) last.lines.push(line);
    else blocks.push({ color, lines: [line] });
  }
  return blocks;
}

function PatchText({ patch }: { patch: string }) {
  return (
    <Box component="pre" sx={{ ...TEXT_BOX, maxHeight: '50vh' }}>
      {coloredBlocks(patch).map(({ color, lines }, index) => (
        <Box key={index} component="span" sx={{ display: 'block', color }}>{lines.join('\n') || ' '}</Box>
      ))}
    </Box>
  );
}

/** What another machine's work changed in one item, with one click to take it back (#1926). */
export default function MachineChangeSheet({ change, onClose, onNotice }: {
  change: MachineChangeView;
  onClose: () => void;
  onNotice?: (text: string) => void;
}) {
  const { t, formatDate } = useI18n();
  const translate = useLatest(t);
  const [detail, setDetail] = useState<MachineChangeDetail | null>(null);
  const [problem, setProblem] = useState<{ during: 'read' | 'undo' | 'keep'; problem: FleetProblem } | null>(null);
  const [busy, setBusy] = useState<'undo' | 'keep' | null>(null);
  const [round, setRound] = useState(0);
  const latestAt = change.by.at(-1)?.at;

  useEffect(() => {
    let current = true;
    void fleetRequest<MachineChangeDetail>(FLEET_API.change(change.id), {}, translate.current).then((result) => {
      if (!current) return;
      if (result.ok) {
        setDetail(result.data);
        setProblem(null);
      } else {
        setProblem({ during: 'read', problem: result.problem });
      }
    });
    return () => { current = false; };
  }, [change.id, latestAt, round, translate]);

  const settle = async (action: 'undo' | 'keep') => {
    setBusy(action);
    setProblem(null);
    const result = await fleetRequest<{ ok: true }>(FLEET_API.change(change.id), { method: 'POST', body: { action } }, t);
    setBusy(null);
    if (!result.ok) {
      setProblem({ during: action, problem: result.problem });
      return;
    }
    if (action === 'undo') machineChangeUndone(change.kind);
    onNotice?.(t(action === 'undo' ? 'machineChange.undone' : 'machineChange.kept', { name: change.kind === 'setting' ? settingName(change.name, t) : change.name }));
    onClose();
    void refreshMachineChanges();
  };

  const nothingToSee = detail && detail.values.length === 0 && !detail.patch;
  return (
    <Sheet open onClose={onClose} title={changedItem(change, t)}>
      <Stack spacing={2}>
        <Box>
          <Typography>{changeLine(change, t, formatDate)}</Typography>
          {change.by.length > 1 && (
            <Typography variant="body2" color="text.secondary">
              {t('machineChange.alsoBy', { names: change.by.slice(0, -1).map(entry => `${entry.name} (${changeTime(entry.at, formatDate)})`).join(', ') })}
            </Typography>
          )}
          {change.kind === 'files' && <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{change.itemId}</Typography>}
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{t(change.kind === 'files' ? 'machineChange.explain.files' : `machineChange.explain.${change.what}`)}</Typography>
        </Box>
        {problem && (
          <FleetProblemAlert
            problem={problem.problem}
            heading={t(`machineChange.failed.${problem.during}`)}
            onRetry={problem.during === 'read' ? () => setRound(value => value + 1) : undefined}
          />
        )}
        {!detail && !problem && <CircularProgress size={26} aria-label={t('common.loading')} sx={{ alignSelf: 'center' }} />}
        {detail && !detail.canUndo && <Alert severity="warning" variant="outlined">{t('machineChange.noEarlierState')}</Alert>}
        {detail?.values.map(value => <ValueDifference key={`${value.step ?? ''}:${value.field}`} value={value} />)}
        {detail?.patch && <PatchText patch={detail.patch} />}
        {nothingToSee && detail.canUndo && <Typography variant="body2" color="text.secondary">{t('machineChange.nothingVisible')}</Typography>}
        <Stack direction="row" spacing={1} sx={{ position: 'sticky', bottom: 0, py: 1, justifyContent: 'flex-end', bgcolor: 'background.paper' }}>
          <QuietButton onClick={() => void settle('keep')} loading={busy === 'keep'} disabled={busy !== null}>{t('machineChange.keep')}</QuietButton>
          <MainButton
            startIcon={<UndoRounded />}
            onClick={() => void settle('undo')}
            loading={busy === 'undo'}
            disabled={busy !== null || !detail?.canUndo}
          >
            {t('machineChange.undo')}
          </MainButton>
        </Stack>
      </Stack>
    </Sheet>
  );
}
