"use client";

import React, { useEffect, useState } from 'react';
import { Alert, Box, Button, CircularProgress, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import {
  AGENT_CAPACITY_FIELDS,
  AGENT_CAPACITY_RANGES,
  type AgentCapacityField,
  type AgentCapacityPatch,
  type AgentCapacitySettings as SavedCapacity,
} from '@/shared/agentCapacity';
import { WORKFLOW_SIZE_GUIDES, type WorkflowSizeGuide } from '@/shared/types/workflow';

const ENDPOINT = '/api/agent-capacity';

interface CapacityView {
  saved: SavedCapacity;
  automatic: Record<AgentCapacityField, number>;
}

const SIZE_LABELS: Record<WorkflowSizeGuide, TranslationKey> = {
  small: 'settings.agentCapacity.sizeSmall',
  medium: 'settings.agentCapacity.sizeMedium',
  large: 'settings.agentCapacity.sizeLarge',
  none: 'settings.agentCapacity.sizeNone',
};

type Status = 'loading' | 'idle' | 'saving' | 'saved' | 'load-failed' | 'save-failed';

const LABELS: Record<AgentCapacityField, TranslationKey> = {
  maxRuns: 'settings.agentCapacity.maxRuns',
  maxWorkspaceRuns: 'settings.agentCapacity.maxWorkspaceRuns',
  maxWorkspaceStreams: 'settings.agentCapacity.maxWorkspaceStreams',
  maxHelpers: 'settings.agentCapacity.maxHelpers',
  stallMinutes: 'settings.agentCapacity.stallMinutes',
};

function fieldsFrom(saved: SavedCapacity): Record<AgentCapacityField, string> {
  return Object.fromEntries(AGENT_CAPACITY_FIELDS.map((field) => [field, saved[field] === undefined ? '' : String(saved[field])])) as Record<AgentCapacityField, string>;
}

function parsed(field: AgentCapacityField, text: string): number | null | 'invalid' {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (!/^\d+$/.test(trimmed)) return 'invalid';
  const value = Number(trimmed);
  const range = AGENT_CAPACITY_RANGES[field];
  return Number.isSafeInteger(value) && value >= range.min && value <= range.max ? value : 'invalid';
}

/**
 * How much FLUJO runs at once (#1706). Every number grows with the computer;
 * an empty field keeps the automatic number, shown as its placeholder.
 */
export default function AgentCapacitySettings() {
  const { t, formatNumber } = useI18n();
  const [view, setView] = useState<CapacityView | null>(null);
  const [fields, setFields] = useState<Record<AgentCapacityField, string> | null>(null);
  const [size, setSize] = useState<WorkflowSizeGuide>('medium');
  const [status, setStatus] = useState<Status>('loading');

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(ENDPOINT);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json() as CapacityView;
        if (cancelled) return;
        setView(data);
        setFields(fieldsFrom(data.saved));
        setSize(data.saved.workflowSize ?? 'medium');
        setStatus('idle');
      } catch {
        if (!cancelled) setStatus('load-failed');
      }
    })();
    return () => { cancelled = true; };
  }, []);

  if (status === 'loading') return <CircularProgress size={18} aria-label={t('settings.agentCapacity.loading')} />;
  if (!view || !fields) return <Alert severity="error">{t('settings.agentCapacity.loadFailed')}</Alert>;

  const values = AGENT_CAPACITY_FIELDS.map((field) => [field, parsed(field, fields[field])] as const);
  const invalid = values.some(([, value]) => value === 'invalid');
  const changed = values.some(([field, value]) => value !== 'invalid' && (value ?? undefined) !== view.saved[field])
    || size !== (view.saved.workflowSize ?? 'medium');

  const save = async () => {
    const patch: AgentCapacityPatch = {};
    for (const [field, value] of values) if (value !== 'invalid') patch[field] = value;
    patch.workflowSize = size === 'medium' ? null : size;
    setStatus('saving');
    try {
      const response = await fetch(ENDPOINT, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json() as CapacityView;
      setView(data);
      setFields(fieldsFrom(data.saved));
      setSize(data.saved.workflowSize ?? 'medium');
      setStatus('saved');
    } catch {
      setStatus('save-failed');
    }
  };

  return (
    <Box component="section" aria-labelledby="agent-capacity-title">
      <Typography id="agent-capacity-title" variant="body1">{t('settings.section.agentCapacity')}</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, mb: 2 }}>{t('settings.agentCapacity.intro')}</Typography>
      <Stack spacing={2} sx={{ maxWidth: 420 }}>
        {AGENT_CAPACITY_FIELDS.map((field) => {
          const value = parsed(field, fields[field]);
          const range = AGENT_CAPACITY_RANGES[field];
          return (
            <TextField
              key={field}
              name={field}
              label={t(LABELS[field])}
              value={fields[field]}
              onChange={(event) => { setFields({ ...fields, [field]: event.target.value }); if (status !== 'saving') setStatus('idle'); }}
              placeholder={t('settings.agentCapacity.automatic', { value: formatNumber(view.automatic[field]) })}
              helperText={value === 'invalid'
                ? t('settings.agentCapacity.invalid', { min: formatNumber(range.min), max: formatNumber(range.max) })
                : t('settings.agentCapacity.automatic', { value: formatNumber(view.automatic[field]) })}
              error={value === 'invalid'}
              slotProps={{ htmlInput: { inputMode: 'numeric' } }}
              size="small"
            />
          );
        })}
        <TextField
          select
          name="workflowSize"
          label={t('settings.agentCapacity.workflowSize')}
          value={size}
          onChange={(event) => { setSize(event.target.value as WorkflowSizeGuide); if (status !== 'saving') setStatus('idle'); }}
          helperText={t('settings.agentCapacity.workflowSizeHelp')}
          size="small"
        >
          {WORKFLOW_SIZE_GUIDES.map((guide) => <MenuItem key={guide} value={guide}>{t(SIZE_LABELS[guide])}</MenuItem>)}
        </TextField>
        <Box>
          <Button variant="contained" onClick={() => void save()} disabled={invalid || !changed || status === 'saving'}>
            {t('settings.agentCapacity.save')}
          </Button>
        </Box>
        {status === 'saved' && <Alert severity="success">{t('settings.agentCapacity.saved')}</Alert>}
        {status === 'save-failed' && <Alert severity="error">{t('settings.agentCapacity.saveFailed')}</Alert>}
      </Stack>
    </Box>
  );
}
