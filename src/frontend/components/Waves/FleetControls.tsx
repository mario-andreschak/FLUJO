'use client';

import React, { useMemo, useState } from 'react';
import { Alert, Box, Button, Chip, Link, MenuItem, Stack, TextField, Tooltip, Typography } from '@mui/material';
import DragIndicatorIcon from '@mui/icons-material/DragIndicator';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { FactoryFleet, FactoryFleetControl, FactoryFleetRequestKind } from '@/shared/types/factoryFleets';
import type { FleetChange } from './useFleetRequests';

export type FileChange = (kind: FactoryFleetRequestKind, fields: Record<string, unknown>, label: string) => Promise<boolean>;

const time = (value: string | null | undefined) => {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date.toLocaleString() : '';
};

/** A button for one control of the door: greyed out with FACTORY's reason when it cannot be used now. */
export function ControlButton({ control, onClick, children, testId, variant = 'outlined', color }: {
  control: FactoryFleetControl | undefined; onClick: () => void; children: React.ReactNode; testId?: string;
  variant?: 'outlined' | 'contained' | 'text'; color?: 'primary' | 'error' | 'warning' | 'inherit';
}) {
  const disabled = !control?.available;
  const button = <Button size="small" variant={variant} color={color} disabled={disabled} onClick={onClick} data-testid={testId}>{children}</Button>;
  return control?.why ? <Tooltip title={control.why}><span>{button}</span></Tooltip> : button;
}

/** The changes made from this card and where each stands (from the request's progress on the fleet). */
export function FleetChanges({ changes }: { changes: FleetChange[] }) {
  const { t } = useI18n();
  if (!changes.length) return null;
  return (
    <Stack spacing={0.5} sx={{ mt: 0.5 }} aria-live="polite">
      {changes.map((change) => {
        const state = change.status === 'sending' || change.status === 'waiting' || change.status === 'queued' ? 'waiting'
          : change.status === 'running' || change.status === 'retry' ? 'running'
            : change.status === 'not-sent' ? 'sendFailed' : change.status;
        const severity = state === 'done' ? 'success' : state === 'failed' || state === 'refused' || state === 'sendFailed' ? 'error' : 'info';
        return (
          <Alert key={change.key} severity={severity} sx={{ py: 0 }} data-testid={`fleet-change-${change.kind}`} data-status={change.status}>
            {t(`ultrateam.fleet.request.${state}` as TranslationKey, { what: change.label })}{change.text ? ` · ${change.text}` : ''}
          </Alert>
        );
      })}
    </Stack>
  );
}

/** The issues in the order the fleet takes them: the set priority first, then the others on its board. */
function queueOf(fleet: FactoryFleet): number[] {
  const priority = fleet.controls?.['set-priority']?.issues ?? fleet.intake?.priority ?? [];
  const others = fleet.board.tasks.filter((task) => task.issue && task.column !== 'done').map((task) => task.issue as number);
  return [...new Set([...priority, ...others])];
}

/**
 * The owner's controls on a fleet card (#1817): size, reasoning effort, goal, the model list and the work queue. Each
 * change is a request to the fleet's operator; FACTORY's `controls` say which can be made now, and why not.
 */
export default function FleetControls({ fleet, file }: { fleet: FactoryFleet; file: FileChange }) {
  const { t } = useI18n();
  const controls = fleet.controls ?? {};
  const kindLabel = (kind: FactoryFleetRequestKind) => t(`ultrateam.fleet.kind.${kind}` as TranslationKey);
  const planned = controls.resize?.machines ?? fleet.fleet.machines;
  // What the owner typed; until then the planned size.
  const [sizeDraft, setSizeDraft] = useState<string | null>(null);
  const size = sizeDraft ?? String(planned);
  const [editingGoal, setEditingGoal] = useState(false);
  const [goal, setGoal] = useState(fleet.fleet.goal ?? '');
  const serverQueue = useMemo(() => queueOf(fleet), [fleet]);
  const [queue, setQueue] = useState<number[] | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  const [first, setFirst] = useState('');
  const shownQueue = queue ?? serverQueue;
  const parked = fleet.machines.filter((machine) => machine.parked).length;
  const efforts = controls.rollout?.efforts ?? [];
  const effort = controls.rollout?.reasoningEffort ?? fleet.fleet.reasoningEffort ?? '';
  const repo = fleet.repo;
  const titleOf = (issue: number) => fleet.board.tasks.find((task) => task.issue === issue)?.title;

  const move = (from: number, to: number) => {
    const next = [...shownQueue];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    setQueue(next);
  };
  const sizeNumber = Number(size);
  const sizeValid = Number.isSafeInteger(sizeNumber) && sizeNumber >= 1 && sizeNumber <= 256 && sizeNumber !== planned;

  return (
    <Box data-testid={`fleet-controls-${fleet.fleetId}`} sx={{ mt: 1, display: 'grid', gap: 1, gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))' } }}>
      <Box>
        <Typography variant="subtitle2">{t('ultrateam.fleet.size')}</Typography>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mt: 0.5 }}>
          <TextField size="small" type="number" value={size} onChange={(event) => setSizeDraft(event.target.value)} sx={{ width: 96 }}
            slotProps={{ htmlInput: { min: 1, max: 256, 'aria-label': t('ultrateam.fleet.size') } }} />
          <ControlButton control={controls.resize} testId="fleet-resize" onClick={() => { if (sizeValid) { void file('resize', { machines: sizeNumber }, `${kindLabel('resize')}: ${sizeNumber}`); setSizeDraft(null); } }}>
            {t('ultrateam.fleet.sizeSet')}
          </ControlButton>
          {parked > 0 && <Typography variant="caption" color="text.secondary">{t('ultrateam.fleet.parked', { count: parked })}</Typography>}
        </Stack>

        <Typography variant="subtitle2" sx={{ mt: 1 }}>{t('ultrateam.fleet.models')}</Typography>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{fleet.fleet.model ?? '?'}</Typography>
        {fleet.modelPolicy && (
          <Typography variant="caption" sx={{ display: 'block' }} data-testid="fleet-model-policy">
            {fleet.modelPolicy.modelId
              ? <>{t('ultrateam.fleet.policy', { name: fleet.modelPolicy.name, members: fleet.modelPolicy.members.join(', ') || '?' })}{' '}
                <Link href={`/models?edit=${encodeURIComponent(fleet.modelPolicy.modelId)}`}>{t('ultrateam.fleet.policyEdit')}</Link></>
              : t('ultrateam.fleet.policyMissing', { name: fleet.modelPolicy.name })}
          </Typography>
        )}
        {efforts.length > 0 && (
          <Tooltip title={controls.rollout?.why ?? ''}>
            <TextField select size="small" label={t('ultrateam.fleet.effort')} value={efforts.includes(effort) ? effort : ''} disabled={!controls.rollout?.available}
              onChange={(event) => { if (event.target.value !== effort) void file('rollout', { reasoningEffort: event.target.value }, `${kindLabel('rollout')}: ${event.target.value}`); }}
              sx={{ mt: 1, minWidth: 180 }} slotProps={{ select: { inputProps: { 'data-testid': 'fleet-effort' } } }}>
              {efforts.map((value) => <MenuItem key={value} value={value}>{value}</MenuItem>)}
            </TextField>
          </Tooltip>
        )}

        <Typography variant="subtitle2" sx={{ mt: 1 }}>{t('ultrateam.fleet.goal')}</Typography>
        {editingGoal ? (
          <Stack spacing={0.5} sx={{ mt: 0.5 }}>
            <TextField multiline minRows={2} maxRows={8} size="small" value={goal} onChange={(event) => setGoal(event.target.value)}
              slotProps={{ htmlInput: { maxLength: 4000, 'aria-label': t('ultrateam.fleet.goal') } }} />
            <Stack direction="row" spacing={1}>
              <Button size="small" variant="contained" disabled={!goal.trim()} data-testid="fleet-goal-save"
                onClick={() => { void file('set-goal', { text: goal.trim() }, kindLabel('set-goal')); setEditingGoal(false); }}>{t('ultrateam.fleet.save')}</Button>
              <Button size="small" onClick={() => { setGoal(fleet.fleet.goal ?? ''); setEditingGoal(false); }}>{t('ultrateam.fleet.cancel')}</Button>
            </Stack>
          </Stack>
        ) : (
          <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
            <Typography variant="body2" sx={{ flex: 1, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{fleet.fleet.goal || t('ultrateam.fleet.noGoal')}</Typography>
            <ControlButton control={controls['set-goal']} variant="text" testId="fleet-goal-edit" onClick={() => { setGoal(fleet.fleet.goal ?? ''); setEditingGoal(true); }}>
              {t('ultrateam.fleet.edit')}
            </ControlButton>
          </Stack>
        )}
        {fleet.fleet.goalBy && <Typography variant="caption" color="text.secondary">{t('ultrateam.fleet.goalBy', { by: fleet.fleet.goalBy, time: time(fleet.fleet.goalSetAt) })}</Typography>}
      </Box>

      <Box>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <Typography variant="subtitle2" sx={{ flex: 1 }}>{t('ultrateam.fleet.queue')}</Typography>
          {fleet.intake?.paused === 'on request'
            ? <ControlButton control={controls['resume-intake']} variant="text" testId="fleet-resume-intake" onClick={() => void file('resume-intake', {}, kindLabel('resume-intake'))}>{kindLabel('resume-intake')}</ControlButton>
            : <ControlButton control={controls['pause-intake']} variant="text" testId="fleet-pause-intake" onClick={() => void file('pause-intake', {}, kindLabel('pause-intake'))}>{kindLabel('pause-intake')}</ControlButton>}
        </Stack>
        {fleet.intake?.paused === 'on request' && <Chip size="small" color="warning" label={t('ultrateam.fleet.intakeHeld')} />}
        {controls['set-priority'] ? (<>
          {shownQueue.length === 0 && <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{t('ultrateam.fleet.queueEmpty')}</Typography>}
          {shownQueue.length > 1 && <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{t('ultrateam.fleet.queueHint')}</Typography>}
          <Stack component="ol" role="list" aria-label={t('ultrateam.fleet.queue')} spacing={0.5} sx={{ listStyle: 'none', p: 0, m: 0, mt: 0.5 }}>
            {shownQueue.map((issue, index) => (
              <Box component="li" key={issue} draggable data-testid={`fleet-queue-${issue}`}
                onDragStart={() => setDragged(index)} onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => { event.preventDefault(); if (dragged !== null && dragged !== index) move(dragged, index); setDragged(null); }}
                onKeyDown={(event) => {
                  if (event.altKey && event.key === 'ArrowUp' && index > 0) { event.preventDefault(); move(index, index - 1); }
                  if (event.altKey && event.key === 'ArrowDown' && index < shownQueue.length - 1) { event.preventDefault(); move(index, index + 1); }
                }}
                tabIndex={0} sx={{ display: 'flex', alignItems: 'center', gap: 0.5, border: 1, borderColor: 'divider', borderRadius: 1, px: 0.5, cursor: 'grab', opacity: dragged === index ? 0.5 : 1 }}>
                <DragIndicatorIcon fontSize="small" color="disabled" />
                <Typography variant="caption" sx={{ fontWeight: 600 }}>{index + 1}.</Typography>
                {repo ? <Link variant="caption" href={`https://github.com/${repo}/issues/${issue}`} target="_blank" rel="noopener noreferrer">#{issue}</Link>
                  : <Typography variant="caption">#{issue}</Typography>}
                <Typography variant="caption" color="text.secondary" noWrap sx={{ flex: 1, minWidth: 0 }}>{titleOf(issue) ?? ''}</Typography>
              </Box>
            ))}
          </Stack>
          <Stack direction="row" spacing={1} sx={{ mt: 0.5, alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
            <TextField size="small" value={first} onChange={(event) => setFirst(event.target.value.replace(/[^0-9]/g, ''))} sx={{ width: 120 }}
              slotProps={{ htmlInput: { inputMode: 'numeric', 'aria-label': t('ultrateam.fleet.queueFirst') } }} placeholder="#" />
            <Button size="small" disabled={!Number(first)} onClick={() => { setQueue([Number(first), ...shownQueue.filter((issue) => issue !== Number(first))]); setFirst(''); }}>
              {t('ultrateam.fleet.queuePut')}
            </Button>
            <ControlButton control={queue ? controls['set-priority'] : { available: false }} variant="contained" testId="fleet-queue-save"
              onClick={() => { void file('set-priority', { issues: shownQueue }, kindLabel('set-priority')); setQueue(null); }}>{t('ultrateam.fleet.queueSave')}</ControlButton>
            {queue && <Button size="small" onClick={() => setQueue(null)}>{t('ultrateam.fleet.cancel')}</Button>}
          </Stack>
        </>) : null}
        {controls.addWork && (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
            {t('ultrateam.fleet.addWork', { label: controls.addWork.label })}{' '}
            {repo && <Link href={`https://github.com/${repo}/issues/new?labels=${encodeURIComponent(controls.addWork.label)}`} target="_blank" rel="noopener noreferrer">{t('ultrateam.fleet.addIssue')}</Link>}
          </Typography>
        )}
      </Box>
    </Box>
  );
}
