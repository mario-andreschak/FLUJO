'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  IconButton,
  List,
  ListItem,
  ListItemButton,
  ListItemText,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import CloudOutlinedIcon from '@mui/icons-material/CloudOutlined';
import HubOutlinedIcon from '@mui/icons-material/HubOutlined';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import type { A2APeerView } from '@/shared/types/a2a';
import type { FleetDirectoryEntry, FleetOffers } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { a2aService } from '@/frontend/services/a2a';

export type FleetOfferedItem = FleetOffers['agents'][number] | FleetOffers['models'][number];

export interface RemoteAndA2APickerProps {
  onSelectA2A: (peer: A2APeerView, skillId?: string) => void | Promise<void>;
  onSelectFleet: (
    machine: FleetDirectoryEntry,
    offered: FleetOfferedItem,
    kind: 'agent' | 'model',
  ) => void | Promise<void>;
  disabled?: boolean;
}

const RemoteAndA2APicker: React.FC<RemoteAndA2APickerProps> = ({
  onSelectA2A,
  onSelectFleet,
  disabled = false,
}) => {
  const { t } = useI18n();
  const [peers, setPeers] = useState<A2APeerView[]>([]);
  const [machines, setMachines] = useState<FleetDirectoryEntry[]>([]);
  const [peersLoading, setPeersLoading] = useState(true);
  const [fleetLoading, setFleetLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [connectUrl, setConnectUrl] = useState('');
  const [connectName, setConnectName] = useState('');
  const [connectToken, setConnectToken] = useState('');
  const [connecting, setConnecting] = useState(false);

  const loadAll = useCallback(async (signal?: AbortSignal) => {
    setPeersLoading(true);
    setFleetLoading(true);
    setError(null);
    const peersTask = a2aService
      .listPeers(signal)
      .then((loadedPeers) => {
        if (!signal?.aborted) setPeers(loadedPeers);
      })
      .catch((err) => {
        if (!signal?.aborted) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!signal?.aborted) setPeersLoading(false);
      });
    const fleetTask = a2aService
      .listFleetDirectory(signal)
      .catch(() => [] as FleetDirectoryEntry[])
      .then((loadedMachines) => {
        if (!signal?.aborted) setMachines(loadedMachines.filter((m) => !m.isThis));
      })
      .finally(() => {
        if (!signal?.aborted) setFleetLoading(false);
      });
    await Promise.all([peersTask, fleetTask]);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadAll(controller.signal);
    return () => controller.abort();
  }, [loadAll]);

  const handleConnect = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!connectUrl.trim() || connecting) return;
    setConnecting(true);
    setError(null);
    try {
      const created = await a2aService.registerPeer({
        url: connectUrl.trim(),
        ...(connectName.trim() ? { name: connectName.trim() } : {}),
        ...(connectToken.trim() ? { authToken: connectToken.trim() } : {}),
      });
      setPeers((prev) => [...prev.filter((p) => p.id !== created.id), created]);
      setConnectUrl('');
      setConnectName('');
      setConnectToken('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setConnecting(false);
    }
  };

  const handleDeletePeer = async (peerId: string) => {
    try {
      await a2aService.deletePeer(peerId);
      setPeers((prev) => prev.filter((p) => p.id !== peerId));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <Stack spacing={2}>
      <Paper variant="outlined" component="form" onSubmit={handleConnect} sx={{ p: 1.5, borderRadius: 2 }}>
        <Stack spacing={1.25}>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <HubOutlinedIcon fontSize="small" color="primary" />
            <Typography variant="subtitle2" sx={{ fontWeight: 700, flex: 1 }}>
              {t('chat.a2a.connectTitle')}
            </Typography>
            <IconButton size="small" onClick={() => void loadAll()} aria-label={t('chat.target.retry')}>
              <ActionIcon.Refresh fontSize="small" />
            </IconButton>
          </Stack>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            <TextField
              size="small"
              fullWidth
              label="A2A URL"
              placeholder={t('chat.a2a.urlPlaceholder')}
              value={connectUrl}
              onChange={(e) => setConnectUrl(e.target.value)}
              disabled={connecting || disabled}
            />
            <TextField
              size="small"
              label="Name"
              placeholder={t('chat.a2a.namePlaceholder')}
              value={connectName}
              onChange={(e) => setConnectName(e.target.value)}
              disabled={connecting || disabled}
              sx={{ minWidth: { sm: 160 } }}
            />
            <TextField
              size="small"
              type="password"
              label="Token"
              placeholder={t('chat.a2a.tokenPlaceholder')}
              value={connectToken}
              onChange={(e) => setConnectToken(e.target.value)}
              disabled={connecting || disabled}
              sx={{ minWidth: { sm: 150 } }}
            />
            <Button
              type="submit"
              variant="contained"
              disabled={!connectUrl.trim() || connecting || disabled}
              sx={{ whiteSpace: 'nowrap' }}
            >
              {connecting ? <CircularProgress size={18} /> : t('chat.a2a.connectBtn')}
            </Button>
          </Stack>
        </Stack>
      </Paper>

      {error && (
        <Alert severity="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {peersLoading && peers.length === 0 ? (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, py: 2 }}>
          <CircularProgress size={20} />
          <Typography color="text.secondary">{t('chat.target.loading')}</Typography>
        </Box>
      ) : !peersLoading && !fleetLoading && peers.length === 0 && machines.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          {t('chat.a2a.noRemote')}
        </Typography>
      ) : (
        <>
          {peers.length > 0 && (
            <Box>
              <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 0.75 }}>
                {t('chat.a2a.peersSection')}
              </Typography>
              <List disablePadding>
                {peers.map((peer) => (
                  <ListItem
                    key={peer.id}
                    disablePadding
                    secondaryAction={
                      <IconButton
                        edge="end"
                        size="small"
                        aria-label={`Remove ${peer.name}`}
                        onClick={() => void handleDeletePeer(peer.id)}
                      >
                        <ActionIcon.Delete fontSize="small" />
                      </IconButton>
                    }
                  >
                    <ListItemButton
                      disabled={disabled}
                      onClick={() => void onSelectA2A(peer, peer.card.skills[0]?.id)}
                      sx={{ borderRadius: 1.5 }}
                    >
                      <HubOutlinedIcon sx={{ mr: 1.5, color: 'primary.main' }} fontSize="small" />
                      <ListItemText
                        primary={
                          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                            <Typography variant="body2" sx={{ fontWeight: 650 }}>
                              {peer.name}
                            </Typography>
                            <Chip size="small" label={`A2A v${peer.card.protocolVersion ?? peer.card.version}`} variant="outlined" />
                            {peer.card.skills.slice(0, 3).map((skill) => (
                              <Chip
                                key={skill.id}
                                size="small"
                                label={skill.name}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void onSelectA2A(peer, skill.id);
                                }}
                              />
                            ))}
                          </Stack>
                        }
                        secondary={peer.card.description || peer.endpointUrl}
                      />
                    </ListItemButton>
                  </ListItem>
                ))}
              </List>
            </Box>
          )}

          {peers.length > 0 && (machines.length > 0 || fleetLoading) && <Divider />}

          {fleetLoading && machines.length === 0 && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, py: 1 }}>
              <CircularProgress size={16} />
              <Typography variant="caption" color="text.secondary">
                {t('chat.a2a.fleetSection')}…
              </Typography>
            </Box>
          )}

          {machines.length > 0 && (
            <Box>
              <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 0.75 }}>
                {t('chat.a2a.fleetSection')}
              </Typography>
              <Stack spacing={1.25}>
                {machines.map((machine) => {
                  const agents = machine.offers?.agents ?? [];
                  const models = machine.offers?.models ?? [];
                  return (
                    <Paper key={machine.machineId} variant="outlined" sx={{ p: 1.25, borderRadius: 2 }}>
                      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 0.75 }}>
                        <CloudOutlinedIcon fontSize="small" color="primary" />
                        <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                          {machine.name}
                        </Typography>
                        <Chip
                          size="small"
                          color={machine.state === 'online' ? 'success' : machine.state === 'sleeping' ? 'warning' : 'default'}
                          label={machine.state}
                        />
                      </Stack>
                      {agents.length === 0 && models.length === 0 ? (
                        <Typography variant="caption" color="text.secondary">
                          {machine.problem?.message ?? 'No agents or models advertised (check "read" & "models" Fleet scopes).'}
                        </Typography>
                      ) : (
                        <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap' }}>
                          {agents.map((agent) => (
                            <Chip
                              key={`agent:${agent.id}`}
                              clickable
                              disabled={disabled}
                              color="primary"
                              variant="outlined"
                              label={`Agent: ${agent.name}`}
                              onClick={() => void onSelectFleet(machine, agent, 'agent')}
                            />
                          ))}
                          {models.map((model) => (
                            <Chip
                              key={`model:${model.id}`}
                              clickable
                              disabled={disabled}
                              variant="outlined"
                              label={`Model: ${model.name}`}
                              onClick={() => void onSelectFleet(machine, model, 'model')}
                            />
                          ))}
                        </Stack>
                      )}
                    </Paper>
                  );
                })}
              </Stack>
            </Box>
          )}
        </>
      )}
    </Stack>
  );
};

export default RemoteAndA2APicker;
