'use client';

import { Alert, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from '@mui/material';
import { useEffect, useId, useRef, useState } from 'react';

import MCPNodeToolList from '@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/MCPNodeToolList';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useServerTools } from '@/frontend/hooks/useServerTools';
import type { PersonaAppGrant } from '@/shared/types/enduringAgent';
import type { MCPToolParameterPresets } from '@/shared/types/mcp';

interface PersonaAppToolsDialogProps {
  open: boolean;
  grant: PersonaAppGrant | null;
  shownName?: string;
  workspaceRoots?: string[];
  busy: boolean;
  saveError?: string | null;
  onClose: () => void;
  onSave: (value: {
    enabledTools: string[];
    toolParameterPresets: MCPToolParameterPresets;
  }) => Promise<boolean>;
}

export default function PersonaAppToolsDialog({
  open,
  grant,
  shownName,
  workspaceRoots,
  busy,
  saveError,
  onClose,
  onSave,
}: PersonaAppToolsDialogProps) {
  const { t } = useI18n();
  const helpId = useId();
  const serverName = open && grant ? grant.mcpServerName : null;
  const { tools, toolsServerName, isLoading, error, retryLoadTools } = useServerTools(serverName);
  const [enabledTools, setEnabledTools] = useState<string[]>([]);
  const [toolParameterPresets, setToolParameterPresets] = useState<MCPToolParameterPresets>({});
  const [saving, setSaving] = useState(false);
  const [saveFailure, setSaveFailure] = useState<string | null>(null);
  const saveErrorRef = useRef<HTMLDivElement>(null);
  const [initializedGrant, setInitializedGrant] = useState<string | null>(null);

  if (!open) {
    if (initializedGrant !== null) setInitializedGrant(null);
    if (saveFailure !== null) setSaveFailure(null);
  } else if (grant && toolsServerName === grant.mcpServerName) {
    const grantRevision = `${grant.id}:${grant.updatedAt}`;
    if (initializedGrant !== grantRevision) {
      const liveToolNames = new Set(tools.map((tool) => tool.name));
      setEnabledTools(grant.enabledTools === undefined
        ? tools.map((tool) => tool.name)
        : grant.enabledTools.filter((toolName) => liveToolNames.has(toolName)));
      setToolParameterPresets(grant.toolParameterPresets ?? {});
      setInitializedGrant(grantRevision);
    }
  }

  const save = async () => {
    if (busy || saving) return;
    setSaving(true);
    setSaveFailure(null);
    try {
      if (await onSave({ enabledTools, toolParameterPresets })) {
        onClose();
      } else {
        setSaveFailure(t('personas.action.failed'));
      }
    } catch (cause) {
      setSaveFailure(cause instanceof Error ? cause.message : t('personas.action.failed'));
    } finally {
      setSaving(false);
    }
  };

  const pending = busy || saving;
  const ready = !!grant && toolsServerName === grant.mcpServerName && !isLoading;

  useEffect(() => {
    if (saveFailure && !pending) saveErrorRef.current?.focus();
  }, [saveFailure, pending]);

  return (
    <Dialog open={open} fullWidth maxWidth="lg" onClose={pending ? undefined : onClose} aria-describedby={helpId}>
      <DialogTitle>
        {t('personas.apps.toolsTitle', { server: shownName || (grant?.mcpServerName ?? '') })}
      </DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <Typography id={helpId} color="text.secondary">{t('personas.apps.toolsHelp')}</Typography>
          {saveFailure && <Alert severity="error" ref={saveErrorRef} tabIndex={-1} aria-live="off">{saveError || saveFailure}</Alert>}
          {isLoading && (
            <Stack direction="row" spacing={1.5} sx={{ alignItems: "center" }} role="status">
              <CircularProgress size={22} aria-hidden="true" />
              <Typography color="text.secondary">{t('personas.apps.loadingTools')}</Typography>
            </Stack>
          )}
          {error && (
            <Alert
              severity="warning"
              action={<Button onClick={retryLoadTools}>{t('personas.retry')}</Button>}
            >
              {error || t('personas.apps.toolsLoadFailed')}
            </Alert>
          )}
          {ready && !error && (
            <MCPNodeToolList
              tools={tools}
              enabledTools={enabledTools}
              onToggle={(toolName) => setEnabledTools((current) => (
                current.includes(toolName)
                  ? current.filter((candidate) => candidate !== toolName)
                  : [...current, toolName]
              ))}
              onActivateAll={() => setEnabledTools(tools.map((tool) => tool.name))}
              onDeactivateAll={() => setEnabledTools([])}
              allowedToolsTitle={t('personas.apps.allowedTools')}
              toolsHelp={t('personas.apps.allowedToolsHelp')}
              parameterPresets={toolParameterPresets}
              onParameterPresetsChange={setToolParameterPresets}
              parameterPresetsTitle={t('personas.apps.toolParametersTitle')}
              parameterPresetsDescription={t('personas.apps.toolParametersHelp')}
              workspaceRoots={workspaceRoots}
            />
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={pending}>{t('personas.action.cancel')}</Button>
        <Button variant="contained" onClick={() => void save()} disabled={pending || !ready || !!error} aria-busy={pending}>
          {t(pending ? 'personas.action.saving' : 'personas.action.save')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
