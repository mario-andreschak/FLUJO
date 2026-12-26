'use client';

import { useEffect, useRef, useState, type MouseEvent, type SyntheticEvent } from 'react';
import {
  Alert,
  Box,
  IconButton,
  Stack,
  TextField,
  Tooltip,
  Typography,
  type SxProps,
  type Theme,
} from '@mui/material';
import GroupAddOutlinedIcon from '@mui/icons-material/GroupAddOutlined';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { ButtonRow, MainButton, QuietButton, Reason, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useShownWorkspaceName } from '@/frontend/hooks/useWorkspaceNames';
import { isMultiUserMode, type SharedItemKind } from '@/frontend/services/sharedItems';
import { copyToWorkspace, listCopyTargets, type CopyDependency, type CopyResult, type CopyTarget } from '@/frontend/services/teamCopy';
import type { Translator } from '@/frontend/i18n/core';
import { reasonOf } from '@/frontend/utils/request';
import { leftOutHint, leftOutPlace } from './leftOutWords';

/**
 * "Copy to a team workspace" (#575). Shows nothing unless sign-in for several
 * people is on. The dialog lets the person pick a workspace they may change,
 * says plainly that keys and passwords stay behind, and afterwards lists what
 * to enter in the team workspace and which other items the copy still needs.
 */

const KIND_KEYS = {
  flow: 'teamCopy.kind.flow',
  model: 'teamCopy.kind.model',
  'mcp-server': 'teamCopy.kind.app',
} as const;

type Step =
  | { kind: 'loading' }
  | { kind: 'choose'; targets: CopyTarget[] }
  | { kind: 'copying'; targets: CopyTarget[] }
  | { kind: 'done'; result: CopyResult; workspace: string }
  | { kind: 'failed'; reason: string; dependencies: readonly CopyDependency[]; targets: CopyTarget[] };

function targetLabel(target: CopyTarget, t: Translator): string {
  if (target.ownerType === 'team') {
    return target.teamName
      ? t('teamCopy.target.namedTeam', { team: target.teamName, workspace: target.shownName })
      : t('teamCopy.target.team', { workspace: target.shownName });
  }
  if (target.mine) return t('teamCopy.target.yours', { workspace: target.shownName });
  return t('teamCopy.target.workspace', { workspace: target.shownName });
}

function DependencyList({ items }: { items: readonly CopyDependency[] }) {
  const { t } = useI18n();
  return (
    <Box component="ul" sx={{ m: 0, pl: 3 }}>
      {items.map(item => (
        <li key={`${item.kind}:${item.id}`}>
          <Typography variant="body2">{item.name} ({t(KIND_KEYS[item.kind])})</Typography>
        </li>
      ))}
    </Box>
  );
}

export interface CopyToTeamButtonProps {
  readonly kind: SharedItemKind;
  readonly itemId: string;
  readonly itemName: string;
  readonly size?: 'small' | 'medium';
  readonly sx?: SxProps<Theme>;
}

export default function CopyToTeamButton({ kind, itemId, itemName, size = 'small', sx }: CopyToTeamButtonProps) {
  const { t } = useI18n();
  const isLookOnly = useIsLookOnly();
  const shownWorkspace = useShownWorkspaceName();
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>({ kind: 'loading' });
  const [target, setTarget] = useState('');
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    let mounted = true;
    void isMultiUserMode().then(on => { if (mounted) setEnabled(on); });
    return () => {
      mounted = false;
      active.current?.abort();
    };
  }, []);

  if (!enabled || isLookOnly) return null;

  const title = t('teamCopy.title');

  const load = () => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setStep({ kind: 'loading' });
    listCopyTargets(controller.signal)
      .then(targets => {
        if (controller.signal.aborted) return;
        const list = (targets ?? []).map(item => ({ ...item, shownName: shownWorkspace(item.shownName) }));
        setTarget(current => list.some(item => item.workspace === current) ? current : list[0]?.workspace ?? '');
        setStep({ kind: 'choose', targets: list });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setStep({ kind: 'failed', reason: reasonOf(error), dependencies: [], targets: [] });
      });
  };

  const openDialog = (event: MouseEvent) => {
    event.stopPropagation();
    setOpen(true);
    load();
  };

  const close = () => {
    active.current?.abort();
    setOpen(false);
  };

  const copy = async (targets: CopyTarget[]) => {
    if (!target) return;
    setStep({ kind: 'copying', targets });
    const answer = await copyToWorkspace(kind, itemId, target);
    if (answer.ok) setStep({ kind: 'done', result: answer.result, workspace: targets.find(({ workspace }) => workspace === target)!.shownName });
    else setStep({ kind: 'failed', reason: answer.hostAccessRequired ? t('mcp.server.hostAccessNeeded', { name: itemName }) : answer.error, dependencies: answer.missingDependencies, targets });
  };

  // Clicks inside the dialog travel up the React tree to the card; keep them here.
  const stop = (event: SyntheticEvent) => event.stopPropagation();
  const targets = step.kind === 'choose' || step.kind === 'copying' || step.kind === 'failed' ? step.targets : [];

  return (
    <Box component="span" onClick={stop} onMouseDown={stop} onKeyDown={stop} sx={{ display: 'inline-flex' }}>
      <Tooltip title={title}>
        <IconButton size={size} aria-label={`${title}: ${itemName}`} onClick={openDialog} sx={sx}>
          <GroupAddOutlinedIcon fontSize={size === 'small' ? 'small' : 'medium'} />
        </IconButton>
      </Tooltip>
      <Sheet open={open} title={t('teamCopy.dialogTitle', { name: itemName })} onClose={close}>
        <Stack spacing={2}>
          {step.kind === 'loading' && <Typography role="status">{t('teamCopy.loading')}</Typography>}

          {(step.kind === 'choose' || step.kind === 'copying' || step.kind === 'failed') && targets.length > 0 && (
            <>
              <Alert severity="info">
                {t('teamCopy.secrets')}
              </Alert>
              <TextField select label={t('teamCopy.copyInto')} value={target} disabled={step.kind === 'copying'}
                slotProps={{ select: { native: true } }} onChange={event => setTarget(event.target.value)}>
                {targets.map(item => <option key={item.workspace} value={item.workspace}>{targetLabel(item, t)}</option>) }
              </TextField>
            </>
          )}

          {step.kind === 'choose' && targets.length === 0 && (
            <Alert severity="info">
              {t('teamCopy.noTargets')}
            </Alert>
          )}

          {step.kind === 'failed' && (
            <Alert severity="error" role="alert">
              <Stack spacing={1}>
                <div><Reason says={t('teamCopy.failed')}>{step.reason}</Reason></div>
                {step.dependencies.length > 0 && <DependencyList items={step.dependencies} />}
              </Stack>
            </Alert>
          )}

          {step.kind === 'done' && (
            <>
              <Alert severity="success" role="status">
                {t('teamCopy.copied', { name: step.result.copied.name, workspace: step.workspace })}
                {kind === 'mcp-server' ? ` ${t('teamCopy.appOff')}` : null}
              </Alert>
              {step.result.missingValues.length > 0 && (
                <Stack spacing={1}>
                  <Typography variant="subtitle2" component="h3">{t('teamCopy.enterValues')}</Typography>
                  <Box component="ul" sx={{ m: 0, pl: 3 }}>
                    {step.result.missingValues.map(item => (
                      <li key={`${item.field} ${item.why}`}>
                        <Typography variant="body2"><strong>{leftOutPlace(item.field, t)}</strong>: {leftOutHint(item, t)}</Typography>
                      </li>
                    ))}
                  </Box>
                </Stack>
              )}
              {step.result.missingDependencies.length > 0 && (
                <Stack spacing={1}>
                  <Typography variant="subtitle2" component="h3">
                    {t('teamCopy.missingDependencies')}
                  </Typography>
                  <DependencyList items={step.result.missingDependencies} />
                </Stack>
              )}
              {step.result.missingValues.length === 0 && step.result.missingDependencies.length === 0 && (
                <Typography variant="body2">{t('teamCopy.ready')}</Typography>
              )}
            </>
          )}
          <ButtonRow>
            {step.kind === 'done' ? <MainButton onClick={close}>{t('teamCopy.done')}</MainButton>
              : step.kind === 'failed' && targets.length === 0 ? <MainButton onClick={load}>{t('common.tryAgain')}</MainButton>
              : (
                <MainButton disabled={step.kind === 'loading' || !target} loading={step.kind === 'copying'} onClick={() => void copy(targets)}>
                  {t(step.kind === 'copying' ? 'teamCopy.copying' : 'teamCopy.copy')}
                </MainButton>
              )}
            {step.kind !== 'done' && <QuietButton onClick={close}>{t('common.cancel')}</QuietButton>}
          </ButtonRow>
        </Stack>
      </Sheet>
    </Box>
  );
}
