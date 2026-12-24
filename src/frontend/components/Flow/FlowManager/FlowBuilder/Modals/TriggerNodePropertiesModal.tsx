"use client";

import React, { useState, useEffect, useCallback } from 'react';
import {
  Dialog,
  DialogContent,
  DialogActions,
  Button,
  Box,
  TextField,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  Switch,
  FormControlLabel,
  Typography,
  Divider,
  Alert,
  CircularProgress,
  Snackbar,
} from '@mui/material';
import DialogHeaderActions from '@/frontend/components/shared/DialogHeaderActions';
import { FlowNode } from '@/frontend/types/flow/flow';
import type { OverlapStrategy, TriggerConfig } from '@/shared/types/plannedExecution';
import {
  plannedExecutionsService,
  PlannedExecutionInput,
} from '@/frontend/services/plannedExecutions';
import { missingInStart, newStart } from '@/frontend/components/automations/form/automationDraft';
import WhenPart from '@/frontend/components/automations/form/WhenPart';
import { flowService } from '@/frontend/services/flow';
import { Flow } from '@/frontend/types/flow/flow';
import { createLogger } from '@/utils/logger';
import { useI18n } from '@/frontend/contexts/I18nContext';

const log = createLogger('frontend/components/FlowBuilder/Modals/TriggerNodePropertiesModal');

interface TriggerNodePropertiesModalProps {
  open: boolean;
  node: FlowNode | null;
  /** The current flow's id — used to link the PlannedExecution record. */
  flowId: string;
  onClose: () => void;
  /**
   * Called when the user saves. The caller should update the node data AND
   * sync the PlannedExecution to the API (see syncTriggerNode in FlowBuilder).
   */
  onSave: (nodeId: string, data: FlowNode['data']) => void;
}

/** What starts the agent, on its map: the same questions as on the page Automations, saved as an automation. */
const TriggerNodePropertiesModal = ({
  open,
  node,
  flowId,
  onClose,
  onSave,
}: TriggerNodePropertiesModalProps) => {
  const { t } = useI18n();
  const [name, setName] = useState(t('flows.trigger.defaultName'));
  const [enabled, setEnabled] = useState(true);
  const [trigger, setTrigger] = useState<TriggerConfig>(() => newStart('schedule'));
  const [overlapStrategy, setOverlapStrategy] = useState<OverlapStrategy>('queue');
  const [prompt, setPrompt] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [flows, setFlows] = useState<Flow[]>([]);

  // Stable execution id: pre-generated so webhook URL is visible before first save.
  // Stored in the node's properties once the user saves for the first time.
  const [executionId, setExecutionId] = useState(() => crypto.randomUUID());
  const [isSaved, setIsSaved] = useState(false);

  // Load data from the existing node on open
  const seedDeps = [open, node, t];
  const [seededFor, setSeededFor] = useState<readonly unknown[] | null>(null);
  if (!seededFor || seedDeps.some((dep, index) => dep !== seededFor[index])) {
    setSeededFor(seedDeps);
    if (open && node) {
      setSaveError(null);
      const props = node.data.properties || {};
      setName(typeof props.name === 'string' ? props.name : t('flows.trigger.defaultName'));
      setEnabled(props.enabled !== false);
      setTrigger((props.trigger as TriggerConfig) || newStart('schedule'));
      setOverlapStrategy((props.overlapStrategy as OverlapStrategy) || 'queue');
      setPrompt(typeof props.prompt === 'string' ? props.prompt : '');
      if (typeof props.executionId === 'string' && props.executionId) {
        setExecutionId(props.executionId);
        setIsSaved(true);
      } else {
        setExecutionId(crypto.randomUUID());
        setIsSaved(false);
      }
    }
  }

  // Load flows for the FlowEvent panel
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    flowService.loadFlows().then((loaded) => {
      if (!cancelled) setFlows(loaded || []);
    }).catch(() => {
      if (!cancelled) setFlows([]);
    });
    return () => { cancelled = true; };
  }, [open]);

  const handleSave = useCallback(async () => {
    if (!node) return;
    const missing = missingInStart(trigger);
    if (missing) {
      setSaveError(t(`automations.form.missing.${missing}`));
      return;
    }
    setSaving(true);
    setSaveError(null);

    const properties = {
      ...(node.data.properties || {}),
      executionId,
      name,
      enabled,
      trigger,
      overlapStrategy,
      prompt,
    };

    // Synchronize first so a failed request never leaves the canvas pointing
    // at a planned execution that was not created or updated.
    const input: PlannedExecutionInput = {
      name: name.trim() || t('flows.trigger.defaultName'),
      flowId,
      prompt,
      overlapStrategy,
      trigger,
      enabled,
    };

    try {
      let result;
      if (isSaved) {
        result = await plannedExecutionsService.update(executionId, input);
      } else {
        result = await plannedExecutionsService.create({ ...input, id: executionId });
      }
      if (!result.success) {
        setSaveError(result.error || t('flows.trigger.saveFailed'));
        setSaving(false);
        return;
      }
      setIsSaved(true);

      // Persist the node link only after the PlannedExecution API accepted it.
      const label = name.trim() || t('flows.trigger.defaultNode');
      onSave(node.id, {
        ...node.data,
        label,
        type: 'trigger',
        properties,
      });
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : t('flows.trigger.saveFailed'));
      setSaving(false);
      return;
    }

    setSaving(false);
    log.info(`TriggerNodePropertiesModal: Saved trigger node for executionId=${executionId}`);
  }, [node, executionId, name, enabled, trigger, overlapStrategy, prompt, flowId, isSaved, onSave, t]);

  if (!node) return null;

  return (
    <>
      <Dialog
        open={open}
        onClose={onClose}
        maxWidth="md"
        fullWidth
        slotProps={{ paper: {
          sx: {
            borderTop: 5,
            borderColor: '#E91E63',
            maxWidth: '95vw',
            maxHeight: '90vh',
          },
        } }}
      >
        <DialogHeaderActions title={t('flows.trigger.title')} onClose={onClose} />

        <Divider />

        <DialogContent sx={{ p: 3 }}>
          <Alert severity="info" sx={{ mb: 2 }}>
            {t('flows.trigger.info')}
            {!isSaved && (
              <> {t('flows.trigger.createdOnSave')}</>
            )}
          </Alert>

          <TextField
            fullWidth
            label={t('flows.trigger.name')}
            value={name}
            onChange={(e) => setName(e.target.value)}
            margin="normal"
            placeholder={t('flows.trigger.namePlaceholder')}
          />

          <FormControlLabel
            control={
              <Switch
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                color="primary"
              />
            }
            label={t('flows.trigger.enabled')}
            sx={{ mt: 1, mb: 1 }}
          />

          <Box sx={{ my: 2 }}>
            <WhenPart key={executionId} trigger={trigger} onChange={setTrigger} flows={flows} automationId={executionId} isSaved={isSaved} />
          </Box>

          <FormControl fullWidth margin="normal">
            <InputLabel id="overlap-strategy-label">{t('flows.trigger.overlap')}</InputLabel>
            <Select
              labelId="overlap-strategy-label"
              label={t('flows.trigger.overlap')}
              value={overlapStrategy}
              onChange={(e) => setOverlapStrategy(e.target.value as OverlapStrategy)}
            >
              <MenuItem value="skip">{t('flows.trigger.overlapSkip')}</MenuItem>
              <MenuItem value="queue">{t('flows.trigger.overlapQueue')}</MenuItem>
              <MenuItem value="parallel">{t('flows.trigger.overlapParallel')}</MenuItem>
              <MenuItem value="error">{t('flows.trigger.overlapError')}</MenuItem>
            </Select>
          </FormControl>

          <TextField
            fullWidth
            label={t('flows.trigger.prompt')}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            margin="normal"
            multiline
            minRows={2}
            placeholder={t('flows.trigger.promptPlaceholder')}
            helperText={t('flows.trigger.promptHelp')}
          />

          {saveError && (
            <Alert severity="error" sx={{ mt: 2 }}>
              {saveError}
            </Alert>
          )}
        </DialogContent>

        <DialogActions>
          <Button onClick={onClose} disabled={saving}>{t('flows.modal.cancel')}</Button>
          <Button
            onClick={handleSave}
            variant="contained"
            disabled={saving}
            startIcon={saving ? <CircularProgress size={16} /> : undefined}
            sx={{ backgroundColor: '#E91E63', '&:hover': { backgroundColor: '#C2185B' } }}
          >
            {saving ? t('flows.builder.saving') : t('flows.modal.save')}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
};

export default TriggerNodePropertiesModal;
