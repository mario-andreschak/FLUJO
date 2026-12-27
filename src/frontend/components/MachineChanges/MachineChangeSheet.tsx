'use client';

import { useEffect, useState } from 'react';
import { Alert, Box, Stack, Typography } from '@mui/material';
import type { FleetProblem, MachineChangeActionAnswer, MachineChangeDetail, MachineChangeView } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import { FLEET_API, fleetRequest } from '@/frontend/components/Fleet/api';
import FleetProblemAlert from '@/frontend/components/Fleet/FleetProblemAlert';
import { Counts } from '@/frontend/components/ChangedFiles/Counts';
import { FileLines } from '@/frontend/components/ChangedFiles/FileLines';
import { MainButton, QuietButton, Sheet } from '@/frontend/components/ui';
import UndoRounded from '@mui/icons-material/UndoRounded';
import { changedItem, settingName } from '@/frontend/components/Fleet/settingNames';
import { changeLine, changeTime } from './changeWords';
import ValueDifference from './ValueDifference';
import { checkMachineChangesAgain, machineChangeUndone } from './machineChanges';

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
  const [filesLeft, setFilesLeft] = useState<readonly string[]>([]);
  const [changedAgain, setChangedAgain] = useState(false);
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
    if (!detail) return;
    setBusy(action);
    setProblem(null);
    setChangedAgain(false);
    const result = await fleetRequest<MachineChangeActionAnswer>(FLEET_API.change(change.id), { method: 'POST', body: { action, revision: detail.revision } }, t);
    setBusy(null);
    if (!result.ok) {
      setProblem({ during: action, problem: result.problem });
      return;
    }
    if (result.data.changed) {
      setDetail(null);
      setChangedAgain(true);
      setRound(value => value + 1);
      return;
    }
    setFilesLeft(result.data.filesLeft);
    if (result.data.filesLeft.length > 0) {
      setRound(value => value + 1);
      return;
    }
    if (action === 'undo') machineChangeUndone(change.kind);
    onNotice?.(t(action === 'undo' ? 'machineChange.undone' : 'machineChange.kept', { name: change.kind === 'setting' ? settingName(change.name, t) : change.name }));
    onClose();
    checkMachineChangesAgain();
  };

  const nothingToSee = detail && detail.values.length === 0 && !detail.files?.length;
  return (
    <Sheet open onClose={onClose} title={changedItem(change, t)}>
      <Stack spacing={2}>
        <Box>
          <Typography>{changeLine(detail ?? change, t, formatDate)}</Typography>
          {change.by.length > 1 && (
            <Typography variant="body2" color="textSecondary">
              {t('machineChange.alsoBy', { names: change.by.slice(0, -1).map(entry => `${entry.name} (${changeTime(entry.at, formatDate)})`).join(', ') })}
            </Typography>
          )}
          {change.kind === 'files' && <Typography variant="body2" color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>{change.itemId}</Typography>}
          <Typography variant="body2" color="textSecondary" sx={{ mt: 0.5 }}>{t(change.kind === 'files' ? 'machineChange.explain.files' : `machineChange.explain.${change.what}`)}</Typography>
        </Box>
        {detail?.goesOn && <Alert severity="info">{t('machineChange.goesOn', { name: change.by.at(-1)?.name ?? '' })}</Alert>}
        {changedAgain && <Alert severity="info">{t('machineChange.changedAgain')}</Alert>}
        {problem && (
          <FleetProblemAlert
            problem={problem.problem}
            heading={t(`machineChange.failed.${problem.during}`)}
            onRetry={problem.during === 'read' ? () => setRound(value => value + 1) : undefined}
          />
        )}
        {filesLeft.length > 0 && (
          <Alert
            severity="warning"
            sx={{ overflowWrap: 'anywhere' }}
            action={<QuietButton size="small" disabled={busy !== null} onClick={() => void settle('undo')}>{t('ui.tryAgain')}</QuietButton>}
          >
            {t('machineChange.filesLeft', { files: filesLeft.join(', ') })}
          </Alert>
        )}
        {!detail && !problem && <Typography color="textSecondary" role="status">{t('common.loading')}</Typography>}
        {detail && !detail.canUndo && <Alert severity="warning">{t('machineChange.noEarlierState')}</Alert>}
        {detail?.values.map(value => <ValueDifference key={`${value.step ?? ''}:${value.field}`} value={value} />)}
        {detail?.files?.map(file => (
          <Box key={file.path} component="section">
            <Typography component="h3" variant="body2" sx={{ display: 'flex', gap: 1, overflowWrap: 'anywhere', fontWeight: 600 }}>
              {file.shown} <Counts of={file} />
            </Typography>
            <Typography variant="body2" color="textSecondary" component="p" sx={{ mb: 0.5 }}>
              {[
                file.kind !== 'changed' && t(`files.${file.kind}`), file.from && t('files.before', { path: file.from }),
                file.isChangedSince && t('files.changedSince'), file.isUnsure && t('chat.goBack.fileUnsure'), !file.canComeBack && t('files.lost'),
              ].filter(Boolean).join(' · ')}
            </Typography>
            {file.lines && <FileLines of={{ lines: file.lines, noLines: file.noLines }} />}
          </Box>
        ))}
        {nothingToSee && detail.canUndo && <Typography variant="body2" color="textSecondary">{t('machineChange.nothingVisible')}</Typography>}
        <Stack direction="row" spacing={1} sx={{ position: 'sticky', bottom: 0, py: 1, justifyContent: 'flex-end', bgcolor: 'background.paper' }}>
          <QuietButton onClick={() => void settle('keep')} disabled={busy !== null}>{t('machineChange.keep')}</QuietButton>
          <MainButton
            startIcon={<UndoRounded />}
            onClick={() => void settle('undo')}
            disabled={busy !== null || !detail?.canUndo}
          >
            {t('machineChange.undo')}
          </MainButton>
        </Stack>
      </Stack>
    </Sheet>
  );
}
