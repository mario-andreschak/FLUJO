'use client';

import React from 'react';
import { Box, Card, CardContent, Tooltip, Typography } from '@mui/material';
import CancelIcon from '@mui/icons-material/Cancel';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import ErrorIcon from '@mui/icons-material/Error';
import LockIcon from '@mui/icons-material/Lock';
import Spinner from '@/frontend/components/shared/Spinner';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { MCPServerConfig } from '@/shared/types';
import ServerLogo from './ServerLogo';
import TransportBadge from './TransportBadge';

const STATES = {
  connected: { color: 'success.main', text: 'mcp.status.connected', icon: <CheckCircleIcon color="success" /> },
  disconnected: { color: 'text.secondary', text: 'mcp.status.disconnected', icon: <CancelIcon color="action" /> },
  error: { color: 'error.main', text: 'mcp.status.error', icon: <ErrorIcon color="error" /> },
  connecting: { color: 'info.main', text: 'mcp.status.connecting', icon: <Spinner size="small" color="primary" /> },
  initialization: { color: 'info.main', text: 'mcp.status.initialization', icon: <Spinner size="small" color="primary" /> },
  requires_authentication: { color: 'warning.main', text: 'mcp.card.requiresAuth', icon: <LockIcon color="warning" /> },
  requires_approval: { color: 'warning.main', text: 'mcp.status.requiresApproval', icon: <LockIcon color="warning" /> },
} as const;

interface ServerCardProps {
  name: string;
  shownName?: string;
  /** Leave the name out where a heading next to the card already says it. */
  showName?: boolean;
  status: keyof typeof STATES;
  path: string;
  enabled: boolean;
  transport: 'stdio' | 'websocket' | 'sse' | 'streamable';
  selected?: boolean;
  /** The surrounding CardPickerGrid owns semantics and keyboard activation. */
  selectionManaged?: boolean;
  disabled?: boolean;
  /** For the logo of the app. */
  serverConfig?: MCPServerConfig;
  onClick: () => void;
}

/** One app to pick, on pages that let a person choose an app. The page Apps shows rows instead. */
export default function ServerCard({
  name, shownName, showName = true, status, path, enabled, transport,
  selected = false, selectionManaged = false, disabled = false, serverConfig, onClick,
}: ServerCardProps) {
  const { t } = useI18n();
  const visibleName = shownName || serverConfig?.shownName || name;
  const state = STATES[status];
  const stateText = t(status === 'disconnected' && enabled ? 'mcp.status.startsOnUse' : state.text);
  const isButton = !selectionManaged;

  return (
    <Card
      data-tutorial-server-name={name}
      role={isButton ? 'button' : 'article'}
      aria-label={isButton ? undefined : visibleName}
      aria-pressed={isButton ? selected : undefined}
      aria-disabled={disabled || undefined}
      tabIndex={isButton && !disabled ? 0 : undefined}
      onClick={() => { if (!disabled) onClick(); }}
      onKeyDown={isButton && !disabled ? (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        onClick();
      } : undefined}
      sx={{
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.58 : 1,
        height: '100%',
        borderColor: selected ? 'primary.main' : 'divider',
        bgcolor: selected ? 'action.selected' : 'background.paper',
        '&:hover': { borderColor: 'action.active' },
      }}
    >
      <CardContent sx={{ p: 2, pb: 1.5, '&:last-child': { pb: 1.5 } }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.4, minWidth: 0 }}>
          <ServerLogo name={name} config={serverConfig} size={50} />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            {showName && (
              <Typography
                variant="h6"
                component="h3"
                sx={{ overflowWrap: 'anywhere', color: 'text.primary', fontWeight: 700, fontSize: '1.02rem', lineHeight: 1.35 }}
              >
                {visibleName}
              </Typography>
            )}
            {path && path !== '.' && (
              <Typography variant="caption" color="text.secondary" noWrap component="div" title={path} sx={{ mt: 0.15 }}>
                {path}
              </Typography>
            )}
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center', flexShrink: 0, gap: 0.75 }}>
            <Tooltip title={stateText} arrow placement="top" disableInteractive>
              <Box
                component="span"
                role="img"
                tabIndex={-1}
                aria-label={stateText}
                data-testid="server-status-compact"
                sx={{
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                  width: 26, height: 26, lineHeight: 0, outlineOffset: 2, color: state.color, '& svg': { fontSize: 18 },
                }}
              >
                {state.icon}
              </Box>
            </Tooltip>
            <TransportBadge transport={transport} />
          </Box>
        </Box>
      </CardContent>
    </Card>
  );
}
