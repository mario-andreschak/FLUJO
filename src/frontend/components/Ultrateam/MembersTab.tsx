'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, FormControl, InputLabel, MenuItem, Paper, Select, Stack, TextField, Tooltip, Typography,
} from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { UltrateamAction, UltrateamModelChoice, UltrateamView, UltrateamViewMember } from '@/shared/types/ultrateam';
import type { Act } from './LeadMessage';
import { chatPath, openOnMachine, readModelChoices, type ModelSource, type TeamMachine, type TeamPlace } from './api';

/**
 * The Members tab (#1870, #1880, #1889): each member's AI, effort and machine, its last error, Replace and Retire.
 * Machines are named as the team's own machine sees them: no machine id is the machine that hosts the team (#1894).
 */

export const TEAM_MACHINE = '';

/** How the tab reaches the machines: where the team lives, this machine's id, and the name of the team's machine. */
export interface TeamMachines {
  place: TeamPlace;
  thisMachineId?: string;
  teamMachineName: string;
  /** The other machines a member can move to, as the team's machine names them. */
  list: TeamMachine[];
  /** The machines this FLUJO is linked to itself. */
  linkedHere: string[];
}

export function memberStateColor(state: UltrateamViewMember['state']): 'success' | 'default' | 'info' | 'warning' | 'error' {
  if (state === 'working') return 'success';
  if (state === 'done') return 'info';
  if (state === 'failed') return 'error';
  if (state === 'stopped') return 'warning';
  return 'default';
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Whose AIs to read for a member's machine: the team's own machine, this machine (no id), a machine linked here, or a
 * machine only the team's machine reaches (read through it).
 */
export function modelSource(machineId: string, where: Pick<TeamMachines, 'place' | 'thisMachineId' | 'linkedHere'>): ModelSource {
  const host = where.place.machineId;
  if (machineId === TEAM_MACHINE) return host ? { machineId: host } : {};
  if (machineId === where.thisMachineId) return {};
  return host && !where.linkedHere.includes(machineId) ? { machineId, through: host } : { machineId };
}

/** The AIs of each machine, read once per machine while they are shown. */
export function useModelChoices(machineIds: string[], where: TeamMachines): { choices: Record<string, UltrateamModelChoice[]>; problems: Record<string, string> } {
  const [state, setState] = useState<{ choices: Record<string, UltrateamModelChoice[]>; problems: Record<string, string> }>({ choices: {}, problems: {} });
  const wanted = useMemo(() => [...new Set(machineIds)].sort().join('|'), [machineIds]);
  const host = where.place.machineId;
  const { thisMachineId } = where;
  const linkedHere = where.linkedHere.join('|');
  useEffect(() => {
    let cancelled = false;
    for (const machineId of wanted.split('|')) {
      void readModelChoices(modelSource(machineId, { place: { machineId: host }, thisMachineId, linkedHere: linkedHere.split('|') })).then(
        (models) => { if (!cancelled) setState((current) => ({ choices: { ...current.choices, [machineId]: models }, problems: { ...current.problems, [machineId]: '' } })); },
        (error) => { if (!cancelled) setState((current) => ({ ...current, problems: { ...current.problems, [machineId]: errorText(error) } })); },
      );
    }
    return () => { cancelled = true; };
  }, [wanted, host, thisMachineId, linkedHere]);
  return state;
}

interface SeatSelectsProps {
  idPrefix: string;
  model: string;
  effort: string;
  machineId: string;
  choices: UltrateamModelChoice[];
  machines: TeamMachines;
  disabled?: boolean;
  allowMachine: boolean;
  onModel: (model: string, effortStillOffered: boolean) => void;
  onEffort: (effort: string) => void;
  onMachine: (machineId: string) => void;
}

/** Model, effort (only the efforts the chosen AI offers) and machine. */
const SeatSelects: React.FC<SeatSelectsProps> = ({ idPrefix, model, effort, machineId, choices, machines, disabled, allowMachine, onModel, onEffort, onMachine }) => {
  const { t } = useI18n();
  const chosen = choices.find((choice) => choice.id === model || choice.name === model);
  const efforts = chosen?.efforts ?? [];
  const knownModel = !model || Boolean(chosen);
  return (
    <Stack direction="row" useFlexGap spacing={1} sx={{ mt: 1, flexWrap: 'wrap' }}>
      <FormControl size="small" sx={{ flex: '1 1 160px' }} disabled={disabled}>
        <InputLabel id={`${idPrefix}-model`} shrink>{t('ultrateam.member.model')}</InputLabel>
        <Select labelId={`${idPrefix}-model`} label={t('ultrateam.member.model')} displayEmpty notched value={knownModel ? (chosen?.id ?? '') : model}
          onChange={(event) => {
            const next = String(event.target.value);
            const nextChoice = choices.find((choice) => choice.id === next);
            onModel(next, !effort || Boolean(nextChoice?.efforts.includes(effort)));
          }}>
          <MenuItem value="">{t('ultrateam.member.modelDefault')}</MenuItem>
          {!knownModel && <MenuItem value={model}>{model}</MenuItem>}
          {choices.map((choice) => <MenuItem key={choice.id} value={choice.id}>{choice.name}</MenuItem>)}
        </Select>
      </FormControl>
      <FormControl size="small" sx={{ flex: '1 1 160px' }} disabled={disabled || efforts.length === 0} title={chosen && efforts.length === 0 ? t('ultrateam.member.effortNone') : undefined}>
        <InputLabel id={`${idPrefix}-effort`} shrink>{t('ultrateam.member.effort')}</InputLabel>
        <Select labelId={`${idPrefix}-effort`} label={t('ultrateam.member.effort')} displayEmpty notched value={efforts.includes(effort) ? effort : ''}
          onChange={(event) => onEffort(String(event.target.value))}>
          <MenuItem value="">{t('ultrateam.member.effortDefault')}</MenuItem>
          {efforts.map((level) => <MenuItem key={level} value={level}>{level}</MenuItem>)}
        </Select>
      </FormControl>
      {allowMachine && (
        <FormControl size="small" sx={{ flex: '1 1 160px' }} disabled={disabled}>
          <InputLabel id={`${idPrefix}-machine`} shrink>{t('ultrateam.member.machine')}</InputLabel>
          <Select labelId={`${idPrefix}-machine`} label={t('ultrateam.member.machine')} displayEmpty notched value={machineId}
            onChange={(event) => onMachine(String(event.target.value))}>
            <MenuItem value={TEAM_MACHINE}>{machines.teamMachineName}</MenuItem>
            {machineId && !machines.list.some((machine) => machine.machineId === machineId) && <MenuItem value={machineId}>{machineId}</MenuItem>}
            {machines.list.map((machine) => <MenuItem key={machine.machineId} value={machine.machineId}>{machine.name}</MenuItem>)}
          </Select>
        </FormControl>
      )}
    </Stack>
  );
};

function machineName(machineId: string | undefined, machines: TeamMachines): string {
  return machineId ? machines.list.find((machine) => machine.machineId === machineId)?.name ?? machineId : machines.teamMachineName;
}

/**
 * A member's chat lives where its turns run: here, the team's machine or the member's own machine. A chat on another
 * machine opens there through the Fleet (`POST /api/fleet/machines/[id]/open`), never as a missing chat here.
 */
const OpenChat: React.FC<{ member: UltrateamViewMember; machines: TeamMachines }> = ({ member, machines }) => {
  const { t } = useI18n();
  const [problem, setProblem] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const host = member.machineId ?? machines.place.machineId;
  const path = chatPath(member.childConversationId, member.machineId ? undefined : machines.place.workspace);
  if (!host || host === machines.thisMachineId) {
    return <Button size="small" href={path} target="_blank">{t('ultrateam.member.openChat')}</Button>;
  }
  const where = machineName(member.machineId, machines);
  const open = async () => {
    setProblem(null);
    setOpening(true);
    const popup = window.open('about:blank', '_blank');
    try {
      const url = await openOnMachine(host, path);
      if (popup && !popup.closed) { popup.opener = null; popup.location.href = url; } else window.open(url, '_blank', 'noopener');
    } catch (error) {
      popup?.close();
      setProblem(t('ultrateam.member.openChatFailed', { machine: where, error: errorText(error) }));
    } finally { setOpening(false); }
  };
  return (
    <>
      <Tooltip title={t('ultrateam.member.chatElsewhere', { machine: where })}>
        <span><Button size="small" disabled={opening} onClick={() => { void open(); }}>{t('ultrateam.member.openChat')}</Button></span>
      </Tooltip>
      {problem && <Alert severity="error" sx={{ mt: 1, width: '100%' }} onClose={() => setProblem(null)}>{problem}</Alert>}
    </>
  );
};

const MemberCard: React.FC<{
  team: UltrateamView; member: UltrateamViewMember; choices: Record<string, UltrateamModelChoice[]>; machines: TeamMachines; act: Act; busy: boolean;
}> = ({ team, member, choices, machines, act, busy }) => {
  const { t } = useI18n();
  const live = team.status === 'working' || team.status === 'paused';
  const editable = live && member.state !== 'retired';
  const set = (change: Omit<Extract<UltrateamAction, { action: 'set-member' }>, 'action' | 'name'>) => act({ action: 'set-member', name: member.name, ...change });
  return (
    <Paper variant="outlined" role="listitem" aria-label={member.name} data-member={member.name} sx={{ p: 1.5, borderRadius: 2 }}>
      <Stack direction="row" spacing={0.75} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>{member.name}</Typography>
        <Chip size="small" variant="outlined" label={t(`ultrateam.role.${member.role}` as TranslationKey)} />
        <Chip size="small" color={memberStateColor(member.state)} label={t(`ultrateam.member.${member.state}` as TranslationKey)} />
        {member.outside && <Chip size="small" variant="outlined" label={t('ultrateam.member.outside', { program: member.outside })} />}
        <Chip size="small" variant="outlined" label={machineName(member.machineId, machines)} />
        <Box sx={{ flex: 1 }} />
        <OpenChat member={member} machines={machines} />
      </Stack>
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5 }}>
        {t('ultrateam.member.turns', { count: member.turns })}
        {member.usage ? ` · ${t('ultrateam.member.tokens', { input: member.usage.inputTokens.toLocaleString(), output: member.usage.outputTokens.toLocaleString() })}` : ''}
        {member.unread > 0 ? ` · ${t('ultrateam.member.unread', { count: member.unread })}` : ''}
        {member.failures ? ` · ${t('ultrateam.member.failures', { count: member.failures })}` : ''}
        {member.formerOccupants?.length ? ` · ${t('ultrateam.member.formerAgents', { count: member.formerOccupants.length })}` : ''}
      </Typography>
      {member.instructions && <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{member.instructions}</Typography>}
      {!member.outside && !editable && (member.model || member.effort) && (
        <Typography variant="caption" color="text.secondary" component="div">
          {[member.model ? `${t('ultrateam.member.model')}: ${choices[member.machineId ?? TEAM_MACHINE]?.find((choice) => choice.id === member.model)?.name ?? member.model}` : '',
            member.effort ? `${t('ultrateam.member.effort')}: ${member.effort}` : ''].filter(Boolean).join(' · ')}
        </Typography>
      )}
      {!member.outside && editable && (
        <SeatSelects idPrefix={`member-${member.name}`} model={member.model ?? ''} effort={member.effort ?? ''} machineId={member.machineId ?? TEAM_MACHINE}
          choices={choices[member.machineId ?? TEAM_MACHINE] ?? []} machines={machines} disabled={busy} allowMachine
          onModel={(model, effortStillOffered) => { void set({ model: model || null, ...(effortStillOffered ? {} : { effort: null }) }); }}
          onEffort={(effort) => { void set({ effort: effort || null }); }}
          onMachine={(machineId) => { void set({ machineId: machineId || null, model: null, effort: null }); }} />
      )}
      {member.lastError && (
        <Alert severity={member.state === 'failed' ? 'error' : 'warning'} sx={{ mt: 1 }}>
          {t('ultrateam.member.lastError', { error: member.lastError })}
        </Alert>
      )}
      {editable && (
        <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
          <Tooltip title={t('ultrateam.member.replaceHint')}>
            <span><Button size="small" variant={member.state === 'failed' ? 'contained' : 'outlined'} disabled={busy}
              onClick={() => { void act({ action: 'replace-member', name: member.name }); }}>{t('ultrateam.member.replace')}</Button></span>
          </Tooltip>
          {member.role === 'builder' && (
            <Tooltip title={t('ultrateam.member.retireHint')}>
              <span><Button size="small" color="warning" disabled={busy} onClick={() => { void act({ action: 'retire-member', name: member.name }); }}>{t('ultrateam.member.retire')}</Button></span>
            </Tooltip>
          )}
          {member.state !== 'stopped' && member.state !== 'done' && member.state !== 'failed' && (
            <Button size="small" color="inherit" disabled={busy} onClick={() => { void act({ action: 'stop-member', member: member.name }); }}>{t('ultrateam.action.stopMember', { name: member.name })}</Button>
          )}
        </Stack>
      )}
    </Paper>
  );
};

const AddBuilderDialog: React.FC<{
  open: boolean; onClose: () => void; choices: Record<string, UltrateamModelChoice[]>; machines: TeamMachines; act: Act; busy: boolean; onMachine: (machineId: string) => void;
}> = ({ open, onClose, choices, machines, act, busy, onMachine }) => {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [machineId, setMachineId] = useState(TEAM_MACHINE);
  const [instructions, setInstructions] = useState('');
  const submit = async () => {
    const added = await act({ action: 'add-member', member: {
      name: name.trim(), role: 'builder', ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(machineId ? { machineId } : {}),
      ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
    } });
    if (added) { setName(''); setModel(''); setEffort(''); setInstructions(''); onClose(); }
  };
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" aria-labelledby="ultrateam-add-builder">
      <DialogTitle id="ultrateam-add-builder">{t('ultrateam.member.addTitle')}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>{t('ultrateam.member.addHint')}</Typography>
        <TextField autoFocus fullWidth size="small" margin="dense" label={t('ultrateam.member.name')} value={name} onChange={(event) => setName(event.target.value)} />
        <SeatSelects idPrefix="add-builder" model={model} effort={effort} machineId={machineId} choices={choices[machineId] ?? []} machines={machines} allowMachine
          onModel={(next, effortStillOffered) => { setModel(next); if (!effortStillOffered) setEffort(''); }}
          onEffort={setEffort}
          onMachine={(next) => { setMachineId(next); setModel(''); setEffort(''); onMachine(next); }} />
        <TextField fullWidth size="small" margin="dense" multiline minRows={2} label={t('ultrateam.member.instructions')} value={instructions} onChange={(event) => setInstructions(event.target.value)} />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('ultrateam.member.cancel')}</Button>
        <Button variant="contained" disabled={busy || !name.trim()} onClick={() => { void submit(); }}>{t('ultrateam.member.addConfirm')}</Button>
      </DialogActions>
    </Dialog>
  );
};

export const MembersTab: React.FC<{ team: UltrateamView; act: Act; busy: boolean; machines: TeamMachines; machinesProblem: string | null }> = ({ team, act, busy, machines, machinesProblem }) => {
  const { t } = useI18n();
  const [adding, setAdding] = useState(false);
  const [extraMachine, setExtraMachine] = useState<string | null>(null);
  const machineIds = useMemo(() => [TEAM_MACHINE, ...team.members.map((member) => member.machineId ?? TEAM_MACHINE), ...(extraMachine !== null ? [extraMachine] : [])], [team.members, extraMachine]);
  const { choices, problems } = useModelChoices(machineIds, machines);
  const live = team.status === 'working' || team.status === 'paused';
  const modelProblems = Object.entries(problems).filter(([, problem]) => problem);
  return (
    <Box>
      {machinesProblem && <Alert severity="warning" sx={{ mb: 1 }}>{t('ultrateam.member.machinesFailed', { error: machinesProblem })}</Alert>}
      {modelProblems.map(([machineId, problem]) => (
        <Alert key={machineId || 'this'} severity="warning" sx={{ mb: 1 }}>{t('ultrateam.member.modelsFailed', { error: problem })}</Alert>
      ))}
      {live && <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>{t('ultrateam.member.nextTurn')}</Typography>}
      <Stack spacing={1} role="list" aria-label={t('ultrateam.members')}>
        {team.members.map((member) => <MemberCard key={member.name} team={team} member={member} choices={choices} machines={machines} act={act} busy={busy} />)}
      </Stack>
      {live && <Button sx={{ mt: 1 }} variant="outlined" onClick={() => setAdding(true)}>+ {t('ultrateam.member.add')}</Button>}
      <AddBuilderDialog open={adding} onClose={() => setAdding(false)} choices={choices} machines={machines} act={act} busy={busy} onMachine={setExtraMachine} />
    </Box>
  );
};
