'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Box, Button, Chip, Paper, Stack, Typography } from '@mui/material';
import Link from 'next/link';
import SatelliteAltRounded from '@mui/icons-material/SatelliteAltRounded';
import type { FactoryObservatorySnapshot } from '@/shared/types/factoryObservatory';
import { useInterval } from '@/frontend/hooks/timing';
import { useI18n } from '@/frontend/contexts/I18nContext';
import ChatTeamsPanel from './ChatTeamsPanel';
import SwarmFleetsPanel from './SwarmFleetsPanel';

const POLL_MS = 30_000;

function treeOrder(cells: FactoryObservatorySnapshot['cells']) {
  const children = new Map<string, typeof cells>();
  for (const cell of cells) {
    if (cell.parentId === null) continue;
    const siblings = children.get(cell.parentId) ?? [];
    siblings.push(cell);
    children.set(cell.parentId, siblings);
  }
  const ordered: typeof cells = [];
  const pending = [...(cells.filter((cell) => cell.parentId === null))];
  while (pending.length) {
    const cell = pending.pop()!;
    ordered.push(cell);
    pending.push(...(children.get(cell.id) ?? []).sort((a, b) => b.id.localeCompare(a.id)));
  }
  return ordered;
}

/** No FACTORY settings: the view then shows only the chat teams (#1706). */
class FactoryNotConfigured extends Error {
  constructor() { super('FACTORY is not configured for this FLUJO instance.'); }
}

class FactoryLocalOnly extends Error {
  constructor() { super('FACTORY view is only available on the computer running FLUJO or through the owner’s sign-in gate.'); }
}

async function loadSnapshot(): Promise<FactoryObservatorySnapshot> {
  const response = await fetch('/api/factory-observatory', { cache: 'no-store' });
  if (!response.ok) {
    if (response.status === 403) throw new FactoryLocalOnly();
    const body = await response.json().catch(() => null) as { error?: string } | null;
    if (body?.error === 'FACTORY_NOT_CONFIGURED') throw new FactoryNotConfigured();
    throw new Error('FACTORY is unavailable.');
  }
  return await response.json() as FactoryObservatorySnapshot;
}

export default function FactoryObservatoryPanel() {
  const { t } = useI18n();
  const [snapshot, setSnapshot] = useState<FactoryObservatorySnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [localOnly, setLocalOnly] = useState(false);
  const [configured, setConfigured] = useState(true);
  const refresh = useCallback(() => loadSnapshot().then((next) => {
    setSnapshot(next);
    setError(null);
    setLocalOnly(false);
  }, (failure) => {
    if (failure instanceof FactoryNotConfigured) { setConfigured(false); return; }
    if (failure instanceof FactoryLocalOnly) { setLocalOnly(true); setError(failure.message); return; }
    setLocalOnly(false);
    setError(failure instanceof Error ? failure.message : 'FACTORY is unavailable.');
  }), []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useInterval(() => {
    if (document.visibilityState === 'visible') void refresh();
  }, configured && !localOnly ? POLL_MS : null);
  const cells = useMemo(() => treeOrder(snapshot?.cells ?? []), [snapshot]);
  const taskCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of snapshot?.tasks ?? []) if (task.owner) counts.set(task.owner, (counts.get(task.owner) ?? 0) + 1);
    return counts;
  }, [snapshot]);

  return (
    <Paper variant="outlined" data-testid="factory-observatory" sx={{ flex: 1, minHeight: 0, overflow: 'auto', borderRadius: 4, p: 2 }}>
      <Alert
        severity="info"
        icon={<SatelliteAltRounded fontSize="inherit" />}
        sx={{ mb: 1.5, borderRadius: 3 }}
        action={<Button component={Link} href="/fleet" color="inherit" size="small" sx={{ whiteSpace: 'nowrap', fontWeight: 700 }}>{t('fleet.fromWaves.open')}</Button>}
      >
        {t('fleet.fromWaves.text')}
      </Alert>
      <ChatTeamsPanel />
      <SwarmFleetsPanel />
      {configured && (<>
        <Stack direction="row" spacing={1} sx={{ alignItems: "center", flexWrap: "wrap", mb: 1 }}>
          <Typography variant="h6">FACTORY swarm</Typography>
          {snapshot && <Chip size="small" label={snapshot.factoryId} />}
          {snapshot && <Chip size="small" color={snapshot.status === 'paused' ? 'warning' : 'success'} label={snapshot.status} />}
          <Box sx={{ flex: 1 }} />
          <Button size="small" onClick={() => { void refresh(); }}>Refresh</Button>
        </Stack>
        {error && <Alert severity={localOnly ? 'info' : 'warning'} sx={{ mb: 1 }}>{error}{!localOnly && snapshot ? ' Showing the last received snapshot.' : ''}</Alert>}
        {!snapshot && !error && <Typography color="text.secondary">Connecting to FACTORY…</Typography>}
        {snapshot && (
          <>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
              {snapshot.mission} · {snapshot.cells.length} {snapshot.cells.length === 1 ? 'cell' : 'cells'} · {snapshot.tasks.length} {snapshot.tasks.length === 1 ? 'task' : 'tasks'} · {snapshot.unresolvedEffects} unresolved effects
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 1 }}>
              Observed {new Date(snapshot.observedAt).toLocaleString()} · revision {snapshot.revision} · read only
            </Typography>
            <Stack spacing={0.75}>
              {cells.map((cell) => (
                <Paper key={cell.id} variant="outlined" sx={{ ml: Math.min(cell.depth, 12) * 2, px: 1.5, py: 0.75 }}>
                  <Stack direction="row" spacing={1} sx={{ alignItems: "center", flexWrap: "wrap" }}>
                    <Typography variant="body2" sx={{ fontWeight: 700 }}>{cell.id}</Typography>
                    <Chip size="small" variant="outlined" label={cell.role} />
                    <Chip size="small" color={cell.status === 'ready' ? 'success' : 'default'} label={cell.status} />
                    {(taskCounts.get(cell.id) ?? 0) > 0 && <Chip size="small" label={`${taskCounts.get(cell.id)} ${taskCounts.get(cell.id) === 1 ? 'task' : 'tasks'}`} />}
                    <Typography variant="caption" color="text.secondary">{cell.purpose}</Typography>
                  </Stack>
                </Paper>
              ))}
            </Stack>
          </>
        )}
      </>)}
    </Paper>
  );
}
