"use client";

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Box,
  ButtonBase,
  IconButton,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import AddRoundedIcon from '@mui/icons-material/AddRounded';
import HubRoundedIcon from '@mui/icons-material/HubRounded';
import SwapHorizRoundedIcon from '@mui/icons-material/SwapHorizRounded';
import CardPickerDialog from '@/frontend/components/shared/CardPickerDialog';
import type { CardPickerItem } from '@/frontend/components/shared/CardPickerGrid';
import ServerCard from '@/frontend/components/mcp/MCPServerManager/ServerCard';
import { useCardPicker } from '@/frontend/hooks/useCardPicker';
import type { CardGroup } from '@/utils/shared/cardGrouping';
import { useI18n } from '@/frontend/contexts/I18nContext';
import {
  BIG_TUTORIAL_EVENT,
  emitBigTutorialEvent,
  isBigTutorialEvent,
} from '@/frontend/components/Tour/bigTutorialEvents';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';

export interface InspectorMcpConnection {
  nodeId: string;
  serverName: string;
  shownName?: string;
}

export interface InspectorMcpServerOption {
  name: string;
  shownName?: string;
  status?: string;
  transport?: string;
  rootPath?: string;
  serverUrl?: string;
  websocketUrl?: string;
  disabled?: boolean;
  folder?: string;
  favorite?: boolean;
}

interface InspectorMcpServersProps {
  processNodeId: string;
  connections: InspectorMcpConnection[];
  beginnerMode?: boolean;
  heading?: React.ReactNode;
  actionLabel?: string;
  emptyMessage?: React.ReactNode;
  pickerAriaLabel?: string;
  singleSelection?: boolean;
  onConnect: (processNodeId: string, serverName: string) => void | Promise<void>;
  onRemove?: (processNodeId: string, mcpNodeId: string) => void;
  loadServers: () => Promise<InspectorMcpServerOption[]>;
  dataTour?: string;
}

const cardStatus = (status?: string): React.ComponentProps<typeof ServerCard>['status'] => {
  if (status === 'connected' || status === 'disconnected' || status === 'error'
    || status === 'connecting' || status === 'initialization' || status === 'requires_authentication') {
    return status;
  }
  if (status === 'starting') return 'connecting';
  return 'disconnected';
};

const cardTransport = (transport?: string): React.ComponentProps<typeof ServerCard>['transport'] => {
  if (transport === 'websocket' || transport === 'sse' || transport === 'streamable') return transport;
  return 'stdio';
};

const InspectorMcpServers: React.FC<InspectorMcpServersProps> = ({
  processNodeId,
  connections,
  beginnerMode = false,
  heading: headingOverride,
  actionLabel: actionLabelOverride,
  emptyMessage: emptyMessageOverride,
  pickerAriaLabel,
  singleSelection = false,
  onConnect,
  onRemove,
  loadServers,
  dataTour,
}) => {
  const { t } = useI18n();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [availableServers, setAvailableServers] = useState<InspectorMcpServerOption[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const connectedNames = useMemo(
    () => new Set(connections.map(connection => connection.serverName)),
    [connections],
  );
  const connectableServers = useMemo(
    () => availableServers.filter(server => !connectedNames.has(server.name)),
    [availableServers, connectedNames],
  );
  const serverPicker = useCardPicker<InspectorMcpServerOption>('mcp', connectableServers);

  const openPicker = useCallback(async () => {
    setPickerOpen(true);
    setIsLoading(true);
    setLoadError(null);
    try {
      setAvailableServers(await loadServers());
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : t('flows.inspector.mcpLoadError'));
    } finally {
      setIsLoading(false);
    }
  }, [loadServers, t]);

  const setServerSearchTerm = serverPicker.setSearchTerm;
  useEffect(() => {
    const listener = (event: Event) => {
      if (!isBigTutorialEvent(event) || event.detail.type !== 'filter-app-picker') return;
      setServerSearchTerm(event.detail.query);
      void openPicker();
    };
    window.addEventListener(BIG_TUTORIAL_EVENT, listener);
    return () => window.removeEventListener(BIG_TUTORIAL_EVENT, listener);
  }, [openPicker, setServerSearchTerm]);

  const pickServer = async (serverName: string) => {
    setPickerOpen(false);
    await onConnect(processNodeId, serverName);
    emitBigTutorialEvent({ type: 'app-connected', serverName });
  };

  const toServerCell = (server: InspectorMcpServerOption): CardPickerItem => ({
    key: server.name,
    content: <Box data-tutorial-server-name={server.name}>{beginnerMode ? (
      <ButtonBase
        onClick={() => { void pickServer(server.name); }}
        sx={(theme) => ({
          width: '100%',
          minHeight: 74,
          px: 1.5,
          py: 1.25,
          justifyContent: 'flex-start',
          textAlign: 'left',
          border: `1px solid ${theme.palette.divider}`,
          borderRadius: 2.5,
          transition: theme.transitions.create(['border-color', 'background-color']),
          '&:hover': {
            borderColor: 'primary.main',
            backgroundColor: 'action.hover',
          },
        })}
      >
        <HubRoundedIcon color="primary" sx={{ mr: 1.25 }} />
        <Box sx={{ minWidth: 0 }}>
          <Typography
            variant="body2"
            sx={{ fontWeight: 800 }}
            noWrap
            title={server.shownName || server.name}
          >
            {server.shownName || server.name}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {t('flows.inspector.allAppToolsIncluded')}
          </Typography>
        </Box>
      </ButtonBase>
    ) : (
      <ServerCard
        name={server.name}
        shownName={server.shownName}
        status={cardStatus(server.status)}
        path={server.rootPath || server.serverUrl || server.websocketUrl || ''}
        enabled={!server.disabled}
        transport={cardTransport(server.transport)}
        pickerMode
        onClick={() => { void pickServer(server.name); }}
      />
    )}</Box>,
  });
  const pickerItems = serverPicker.items.map(toServerCell);
  const pickerGroups: CardGroup<CardPickerItem>[] | null = serverPicker.groups
    ? serverPicker.groups.map(group => ({ ...group, items: group.items.map(toServerCell) }))
    : null;
  const heading = headingOverride ?? (beginnerMode
    ? t('flows.inspector.stepApps')
    : t('flows.inspector.connectedMcpServers'));
  const addLabel = actionLabelOverride ?? (beginnerMode
    ? t('flows.inspector.addApp')
    : t('flows.inspector.addMcpServer'));
  const emptyMessage = emptyMessageOverride ?? (beginnerMode
    ? t('flows.inspector.noApps')
    : t('flows.inspector.noMcpServers'));

  return (
    <Box
      data-tour={dataTour}
      sx={(theme) => ({
        border: `1px solid ${theme.palette.divider}`,
        borderRadius: 2.5,
        overflow: 'hidden',
      })}
    >
      <Stack direction="row" sx={{ alignItems: "center", justifyContent: "space-between",  px: 1.25, py: 0.75 }}>
        <Typography variant="caption" sx={{ fontWeight: 800 }}>
          {heading}
        </Typography>
        <Tooltip title={addLabel}>
          <IconButton
            data-tour={dataTour ? 'flow-add-app' : undefined}
            size="small"
            aria-label={addLabel}
            onClick={() => { void openPicker(); }}
          >
            {singleSelection
              ? <SwapHorizRoundedIcon fontSize="small" />
              : <AddRoundedIcon fontSize="small" />}
          </IconButton>
        </Tooltip>
      </Stack>

      {connections.length === 0 ? (
        <Typography variant="caption" color="text.secondary" sx={{ display: "block",  px: 1.25, pb: 1.25 }}>
          {emptyMessage}
        </Typography>
      ) : (
        <Stack sx={{ borderTop: 1, borderColor: 'divider' }}>
          {connections.map((connection, index) => (
            <Stack
              key={connection.nodeId}
              direction="row"
              sx={{ alignItems: "center", gap: 0.75,
                minHeight: 42,
                px: 1,
                borderTop: index === 0 ? 0 : 1,
                borderColor: 'divider',
              }}
            >
              <HubRoundedIcon color="primary" sx={{ fontSize: 17 }} />
              <Typography variant="body2" noWrap sx={{ flex: 1, minWidth: 0 }}>
                {connection.shownName || connection.serverName}
              </Typography>
              {!singleSelection && onRemove && (
                <Tooltip title={t(
                    beginnerMode ? 'flows.inspector.removeApp' : 'flows.inspector.removeMcpServer',
                    { server: connection.shownName || connection.serverName },
                  )}>
                  <IconButton
                    size="small"
                    color="error"
                    aria-label={t(
                      beginnerMode ? 'flows.inspector.removeApp' : 'flows.inspector.removeMcpServer',
                      { server: connection.shownName || connection.serverName },
                    )}
                    onClick={() => onRemove(processNodeId, connection.nodeId)}
                  >
                    <ActionIcon.Delete fontSize="small" />
                  </IconButton>
                </Tooltip>
              )}
            </Stack>
          ))}
        </Stack>
      )}

      <CardPickerDialog
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        ariaLabel={pickerAriaLabel ?? (beginnerMode ? t('flows.inspector.chooseApp') : t('flows.serverTools.connectTitle'))}
        isLoading={isLoading}
        error={loadError}
        emptyMessage={beginnerMode ? t('flows.inspector.noAppsToAdd') : t('flows.serverTools.noneToConnect')}
        searchable
        searchPlaceholder={beginnerMode ? t('flows.inspector.searchApps') : t('flows.serverTools.searchServers')}
        searchTerm={serverPicker.searchTerm}
        onSearchChange={serverPicker.setSearchTerm}
        columns={{ xs: 12, sm: 6 }}
        items={pickerItems}
        groups={pickerGroups}
        collapsedKeys={serverPicker.collapsedKeys}
        onToggleGroup={serverPicker.toggleGroup}
      />
    </Box>
  );
};

export default InspectorMcpServers;
