'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Dialog,
  DialogTitle,
  DialogContent,
  Box,
  Typography,
  Tabs,
  Tab,
  Divider,
} from '@mui/material';
import DialogHeaderActions from '@/frontend/components/shared/DialogHeaderActions';
import ToolManager from '../MCPToolManager';
import type { ToolTesterPrefill } from '../MCPToolManager/ToolTester';
import CapabilitiesManager from '../MCPCapabilitiesManager';
import MCPSkillsManager from '../MCPSkillsManager';
import EnvEditor from '../MCPEnvManager/EnvEditor';
import { EnvVarValue } from '@/shared/types/mcp';
import { createLogger } from '@/utils/logger';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import type { SaveServerResult } from '@/frontend/hooks/useServerStatus';
import { updateServerMessage } from './saveServerMessage';

const log = createLogger('frontend/components/mcp/MCPServerManager/ServerDetailsModal');

type EnvRecord = Record<string, { value: string; metadata: { isSecret: boolean } } | string>;

// The subset of the server state this modal needs (from useServerStatus).
export interface DetailsServer {
  name: string;
  shownName: string | undefined;
  status: string;
  env?: Record<string, EnvVarValue>;
}

interface ServerDetailsModalProps {
  server: DetailsServer | null;
  onClose: () => void;
  onSaveEnv: (serverName: string, env: EnvRecord) => Promise<SaveServerResult>;
  onServerRestart: (serverName: string) => Promise<void> | void;
  toolPrefill?: ToolTesterPrefill;
}

type DetailsTab = 'tools' | 'resources' | 'prompts' | 'skills' | 'env';

const statusColor = (status: string) =>
  status === 'connected'
    ? 'success.main'
    : status === 'error'
      ? 'error.main'
      : status === 'connecting' || status === 'initialization'
        ? 'info.main'
        : 'text.secondary';

/**
 * Single tabbed modal for inspecting one MCP server: Tools, Resources, Prompts, and
 * Environment Variables. Replaces the long vertically-stacked panels that grew with the
 * server list and forced endless scrolling. Opened only for enabled servers.
 */
const ServerDetailsModal: React.FC<ServerDetailsModalProps> = ({
  server,
  onClose,
  onSaveEnv,
  onServerRestart,
  toolPrefill,
}) => {
  const { t } = useI18n();
  const [tab, setTab] = useState<DetailsTab>('tools');
  const [envError, setEnvError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  // Reset to the Tools tab whenever a different server is opened.
  useResetOnChange(server?.name, (name) => {
    if (name) setTab('tools');
    setEnvError(null);
  });

  const open = server !== null;

  useEffect(() => {
    if (!open) return;
    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      if (event.target !== document.body && event.target !== document.documentElement) return;
      const dialogRoot = dialogRef.current;
      if (!dialogRoot) return;
      const visibleModals = Array.from(document.querySelectorAll('.MuiModal-root:not(.MuiModal-hidden)'));
      if (visibleModals.length > 0 && visibleModals[visibleModals.length - 1] !== dialogRoot) return;
      event.stopPropagation();
      onClose();
    };
    document.addEventListener('keydown', onDocumentKeyDown);
    return () => document.removeEventListener('keydown', onDocumentKeyDown);
  }, [open, onClose]);
  const serverName = server?.name || '';
  const visibleName = server?.shownName || serverName;
  const statusLabel = (status: string) => {
    switch (status) {
      case 'connected': return t('mcp.status.connected');
      case 'error': return t('mcp.status.error');
      case 'connecting': return t('mcp.status.connecting');
      case 'initialization': return t('mcp.status.initialization');
      default: return t('mcp.status.disconnected');
    }
  };

  const handleSaveEnv = async (env: EnvRecord) => {
    if (server) {
      log.debug(`Saving env for ${server.name}`);
      setEnvError(null);
      const saved = await onSaveEnv(server.name, env);
      if (!saved.ok) {
        const message = updateServerMessage(saved, visibleName, t);
        setEnvError(message);
        throw new Error(message);
      }
    }
  };

  return (
    <Dialog
      ref={dialogRef}
      open={open}
      onClose={onClose}
      fullScreen
      slotProps={{
        paper: {
          sx: {
            // Opt out of the global theme's backdropFilter so that
            // position:fixed descendants (MCP App panels) resolve against
            // the real viewport instead of being clipped by this dialog.
            backdropFilter: 'none',
            borderRadius: 0,
            border: 0,
            margin: 0,
            width: '100%',
            maxWidth: '100%',
            height: '100%',
            maxHeight: '100%',
            display: 'flex',
            flexDirection: 'column',
          },
        },
      }}
    >
      <DialogHeaderActions
        title={(
          <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1.5, minWidth: 0 }}>
            <Typography variant="h6" sx={{ overflowWrap: 'anywhere' }}>{visibleName}</Typography>
            {server && (
              <Typography variant="body2" sx={{ color: statusColor(server.status) }}>
                {statusLabel(server.status)}
              </Typography>
            )}
          </Box>
        )}
        onClose={onClose}
      />
      <DialogTitle component="div" sx={{ pt: 0, pb: 0 }}>
        <Tabs value={tab} onChange={(_, v: DetailsTab) => setTab(v)} sx={{ mt: 0 }}>
          <Tab label={t('mcp.details.tools')} value="tools" />
          <Tab label={t('mcp.details.resources')} value="resources" />
          <Tab label={t('mcp.details.prompts')} value="prompts" />
          <Tab label={t('mcp.details.skills')} value="skills" />
          <Tab label={t('mcp.details.env')} value="env" />
        </Tabs>
      </DialogTitle>
      <Divider />
      <DialogContent sx={{ flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column' }}>
        {/* Keep the active server name; render only the active tab's content. */}
        {open && tab === 'tools' && <ToolManager serverName={serverName} shownName={visibleName} prefill={toolPrefill} />}
        {open && tab === 'resources' && <CapabilitiesManager serverName={serverName} show="resources" />}
        {open && tab === 'prompts' && <CapabilitiesManager serverName={serverName} show="prompts" />}
        {open && tab === 'skills' && <MCPSkillsManager serverName={serverName} shownName={visibleName} />}
        {open && tab === 'env' && (
          <Box sx={{ mt: 1 }}>
            {envError && <Alert severity="error" sx={{ mb: 2 }}>{envError}</Alert>}
            <EnvEditor
              serverName={serverName}
              shownName={visibleName}
              initialEnv={server?.env || {}}
              onSave={handleSaveEnv}
              onServerRestart={async (name) => {
                await onServerRestart(name);
              }}
            />
          </Box>
        )}
      </DialogContent>
    </Dialog>
  );
};

export default ServerDetailsModal;
