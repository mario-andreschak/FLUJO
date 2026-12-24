"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Checkbox,
  Chip,
  CircularProgress,
  Collapse,
  Dialog,
  DialogActions,
  DialogContent,
  Divider,
  FormControlLabel,
  IconButton,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import AddRoundedIcon from '@mui/icons-material/AddRounded';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import HubRoundedIcon from '@mui/icons-material/HubRounded';
import SmartToyRoundedIcon from '@mui/icons-material/SmartToyRounded';
import SwapHorizRoundedIcon from '@mui/icons-material/SwapHorizRounded';
import DialogHeaderActions from '@/frontend/components/shared/DialogHeaderActions';
import CardPickerDialog from '@/frontend/components/shared/CardPickerDialog';
import type { CardPickerItem } from '@/frontend/components/shared/CardPickerGrid';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import ModelCard from '@/frontend/components/models/list/ModelCard';
import ServerCard from '@/frontend/components/mcp/MCPServerManager/ServerCard';
import { useCardPicker } from '@/frontend/hooks/useCardPicker';
import { modelService } from '@/frontend/services/model';
import { mcpService } from '@/frontend/services/mcp';
import type { Model } from '@/shared/types/model';
import { materializeFallbackPolicy } from '@/shared/types/model/fallbackPolicy';
import { modelProviderLabel } from '@/frontend/components/models/providerLabel';
import type { CardGroup } from '@/utils/shared/cardGrouping';
import { createLogger } from '@/utils/logger';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { serverIsUsable } from '@/shared/config/mcpIdleClose';
import { useKeyChange } from './hooks/useKeyedState';
import { shownServerName } from '@/frontend/utils/shownServerName';

const log = createLogger('frontend/components/Chat/QuickChatDialog');

interface QuickChatServerOption {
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

/** A single server selection: whether it is on, and (when customized) the tool subset. */
interface ServerPick {
  selected: boolean;
  /** null = all tools (whole server); otherwise the explicit subset. */
  tools: Set<string> | null;
  expanded: boolean;
  /** Tool names the server exposes, loaded lazily on expand. undefined = not yet loaded. */
  available?: string[];
  loading?: boolean;
  loadError?: boolean;
}

export interface QuickChatStartSelection {
  modelId: string;
  servers: Array<{ name: string; enabledTools?: string[] }>;
  systemPrompt?: string;
  /** Present for saved-agent conversion; omitted by the existing Quick Chat caller. */
  flowName?: string;
}

interface QuickChatDialogProps {
  open: boolean;
  onClose: () => void;
  /** Called with the validated selection when the user starts the chat. */
  onStart: (selection: QuickChatStartSelection) => Promise<void> | void;
  initialModelId?: string;
  lockModelSelection?: boolean;
  initialFlowName?: string;
  flowNameLabel?: string;
  title?: string;
  helpText?: string;
  serversLabel?: string;
  noServersText?: string;
  submitLabel?: string;
  submittingLabel?: string;
  /** Saved-agent conversion only permits servers confirmed connected now. */
  connectedServersOnly?: boolean;
  /** Saved-agent authoring eagerly loads available apps on open. */
  selectApps?: boolean;
}

const toCardStatus = (status?: string): React.ComponentProps<typeof ServerCard>['status'] => {
  if (
    status === 'connected' ||
    status === 'disconnected' ||
    status === 'error' ||
    status === 'connecting' ||
    status === 'initialization' ||
    status === 'requires_authentication' ||
    status === 'requires_approval'
  ) {
    return status;
  }
  if (status === 'starting') return 'connecting';
  return 'disconnected';
};

const toCardTransport = (transport?: string): React.ComponentProps<typeof ServerCard>['transport'] => {
  if (transport === 'websocket' || transport === 'sse' || transport === 'streamable') return transport;
  return 'stdio';
};

async function fetchAvailableServers(connectedServersOnly: boolean): Promise<QuickChatServerOption[]> {
  const serverConfigs = await mcpService.loadServerConfigs();
  if (!Array.isArray(serverConfigs)) throw new Error('Chat setup unavailable');
  const configured = serverConfigs.flatMap((server): QuickChatServerOption[] => {
    if (!server || typeof server !== 'object') return [];
    const record = server as Record<string, unknown>;
    if (record.disabled === true || typeof record.name !== 'string') return [];
    return [{
      name: record.name,
      shownName: typeof record.shownName === 'string' ? record.shownName : undefined,
      transport: typeof record.transport === 'string' ? record.transport : 'stdio',
      rootPath: typeof record.rootPath === 'string' ? record.rootPath : undefined,
      serverUrl: typeof record.serverUrl === 'string' ? record.serverUrl : undefined,
      websocketUrl: typeof record.websocketUrl === 'string' ? record.websocketUrl : undefined,
      disabled: false,
      folder: typeof record.folder === 'string' ? record.folder : undefined,
      favorite: record.favorite === true,
    }];
  });

  const withStatuses = await Promise.all(
    configured.map(async (server): Promise<QuickChatServerOption> => {
      try {
        const status = await mcpService.getServerStatus(server.name);
        return { ...server, status: status?.status };
      } catch {
        return server;
      }
    }),
  );

  return connectedServersOnly
    ? withStatuses.filter((server) => serverIsUsable({ status: server.status, disabled: server.disabled }))
    : withStatuses;
}

const QuickChatDialog: React.FC<QuickChatDialogProps> = ({
  open,
  onClose,
  onStart,
  initialModelId,
  lockModelSelection = false,
  initialFlowName,
  flowNameLabel,
  title,
  helpText,
  serversLabel,
  noServersText,
  submitLabel,
  submittingLabel,
  connectedServersOnly = false,
  selectApps = false,
}) => {
  const { t, tp } = useI18n();
  const [models, setModels] = useState<Model[]>([]);
  const [needsToolModel, setNeedsToolModel] = useState(false);
  const [servers, setServers] = useState<QuickChatServerOption[]>([]);
  const [serversLoaded, setServersLoaded] = useState(false);
  const [loadingServers, setLoadingServers] = useState(false);
  const [serversError, setServersError] = useState<string | null>(null);
  const [listAttempt, setListAttempt] = useState(0);
  const listRequestKey = open
    ? JSON.stringify([listAttempt, selectApps, connectedServersOnly, initialModelId ?? null])
    : null;
  const [loadingLists, setLoadingLists] = useState(listRequestKey !== null);
  const [listsLoaded, setListsLoaded] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const toolLoadGeneration = useRef(0);
  const serverLoadGeneration = useRef(0);

  // Every list request starts as loading; closing keeps the lists for the exit animation.
  useKeyChange(listRequestKey, () => {
    if (listRequestKey === null) return;
    setLoadingLists(true);
    setListsLoaded(false);
    setListError(null);
  });

  const [modelId, setModelId] = useState<string>(open ? initialModelId ?? '' : '');
  const [flowName, setFlowName] = useState<string>(open ? initialFlowName ?? '' : '');
  const [systemPrompt, setSystemPrompt] = useState<string>('');
  const [picks, setPicks] = useState<Record<string, ServerPick>>({});
  const [selectedOrder, setSelectedOrder] = useState<string[]>([]);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [serverPickerOpen, setServerPickerOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  // Ordinary chat loads models right away and lazily loads apps when the user
  // opens the app picker. Saved-agent authoring eagerly loads apps too.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (async () => {
      try {
        const [loadedModels, loadedServers] = await Promise.all([
          modelService.tryLoadModels(),
          selectApps ? fetchAvailableServers(connectedServersOnly) : Promise.resolve<QuickChatServerOption[] | null>(null),
        ]);
        if (cancelled) return;
        if (!Array.isArray(loadedModels)) throw new Error('Chat setup unavailable');
        const availableModels = selectApps
          ? loadedModels
          : loadedModels.filter(model =>
              materializeFallbackPolicy(model, loadedModels).supportsTools !== false);
        setModels(availableModels);
        setNeedsToolModel(loadedModels.length > 0 && availableModels.length === 0);
        if (loadedServers !== null) {
          setServers(loadedServers);
          setServersLoaded(true);
          setServersError(null);
        }
        setListsLoaded(true);
        // Default the model to the preferred/first available one so a user can start in two clicks.
        setModelId(prev => {
          const preferred = initialModelId || prev;
          return availableModels.some(model => model.id === preferred) ? preferred : availableModels[0]?.id || '';
        });
      } catch (err) {
        if (!cancelled) {
          log.warn('Failed to load models/servers for quick chat', err);
          setListError(t('chat.quick.loadFailed'));
        }
      } finally {
        if (!cancelled) setLoadingLists(false);
      }
    })();
    return () => { cancelled = true; };
  }, [connectedServersOnly, initialModelId, listAttempt, open, selectApps, t]);

  // Responses from a closed dialog must not replace a later session's choices.
  useEffect(() => () => {
    toolLoadGeneration.current += 1;
    serverLoadGeneration.current += 1;
  }, [open]);

  // Initialize defaults on open and reset transient state on close.
  useKeyChange(open ? JSON.stringify([initialModelId ?? null, initialFlowName ?? null]) : null, () => {
    if (open) {
      setModelId(initialModelId ?? '');
      setFlowName(initialFlowName ?? '');
      return;
    }
    setSystemPrompt('');
    setFlowName('');
    setPicks({});
    setSelectedOrder([]);
    setServers([]);
    setServersLoaded(false);
    setLoadingServers(false);
    setServersError(null);
    setModelPickerOpen(false);
    setServerPickerOpen(false);
    setStartError(null);
    setStarting(false);
  });

  const loadServersLazily = useCallback(async () => {
    const generation = ++serverLoadGeneration.current;
    setLoadingServers(true);
    setServersError(null);
    try {
      const loaded = await fetchAvailableServers(connectedServersOnly);
      if (generation !== serverLoadGeneration.current) return;
      setServers(loaded);
      setServersLoaded(true);
    } catch (err) {
      if (generation !== serverLoadGeneration.current) return;
      log.warn('Failed to load servers for quick chat picker', err);
      setServersError(t('chat.quick.loadFailed'));
    } finally {
      if (generation === serverLoadGeneration.current) {
        setLoadingServers(false);
      }
    }
  }, [connectedServersOnly, t]);

  const openServerPicker = useCallback(() => {
    setServerPickerOpen(true);
    if (!serversLoaded && !loadingServers) {
      void loadServersLazily();
    }
  }, [loadServersLazily, loadingServers, serversLoaded]);

  const addServer = useCallback((name: string) => {
    setPicks(prev => {
      const current = prev[name];
      return {
        ...prev,
        [name]: { ...(current ?? { tools: null, expanded: false }), selected: true },
      };
    });
    setSelectedOrder(prev => (prev.includes(name) ? prev : [...prev, name]));
    setServerPickerOpen(false);
  }, []);

  const removeServer = useCallback((name: string) => {
    setPicks(prev => {
      const current = prev[name];
      if (!current) return prev;
      return { ...prev, [name]: { ...current, selected: false } };
    });
    setSelectedOrder(prev => prev.filter(item => item !== name));
  }, []);

  const loadTools = useCallback(async (name: string) => {
    const generation = toolLoadGeneration.current;
    setPicks(prev => ({
      ...prev,
      [name]: { ...(prev[name] ?? { selected: true, tools: null, expanded: true }), loading: true, loadError: false },
    }));
    try {
      const { tools, error } = await mcpService.listServerTools(name);
      if (error) throw new Error('App actions unavailable');
      if (generation !== toolLoadGeneration.current) return;
      const names = tools.map((tool) => tool.name);
      setPicks(prev => ({
        ...prev,
        [name]: { ...(prev[name] ?? { selected: true, tools: null, expanded: true }), available: names, loading: false },
      }));
    } catch (err) {
      if (generation !== toolLoadGeneration.current) return;
      log.warn(`Failed to load tools for ${name}`, err);
      setPicks(prev => ({
        ...prev,
        [name]: { ...(prev[name] ?? { selected: true, tools: null, expanded: true }), loading: false, loadError: true },
      }));
    }
  }, []);

  const toggleExpand = useCallback((name: string) => {
    setPicks(prev => {
      const current = prev[name] ?? { selected: true, tools: null, expanded: false };
      return { ...prev, [name]: { ...current, expanded: !current.expanded } };
    });
    // Only a successful result is cached; a failed listing remains retryable.
    const existing = picks[name];
    if (!existing?.expanded && !existing?.available && !existing?.loading) {
      void loadTools(name);
    }
  }, [loadTools, picks]);

  const toggleTool = useCallback((name: string, tool: string, available: string[]) => {
    setPicks(prev => {
      const current = prev[name] ?? { selected: true, tools: null, expanded: true };
      // Materialize the subset from "all" on first individual toggle.
      const currentSet = current.tools ?? new Set(available);
      const next = new Set(currentSet);
      if (next.has(tool)) next.delete(tool); else next.add(tool);
      return { ...prev, [name]: { ...current, selected: true, tools: next } };
    });
  }, []);

  // Card pickers (Models + MCP servers) reusing the dashboard card layouts & saved sort/folder prefs.
  const modelPicker = useCardPicker<Model>('models', models);
  const selectedModel = useMemo(
    () => models.find(model => model.id === modelId),
    [models, modelId],
  );
  const selectedModelLabel = selectedModel?.displayName || selectedModel?.name || '';
  const selectedProviderLabel = selectedModel
    ? (selectedModel.fallbackPolicy
        ? 'Fallback Policy'
        : modelProviderLabel(selectedModel, t))
    : undefined;

  const pickModel = (id: string) => {
    setModelId(id);
    setModelPickerOpen(false);
  };
  const toModelCell = (model: Model): CardPickerItem => ({
    key: model.id,
    content: (
      <ModelCard
        model={model}
        selectable
        selected={model.id === modelId}
        onSelect={pickModel}
      />
    ),
  });
  const modelPickerItems = modelPicker.items.map(toModelCell);
  const modelPickerGroups: CardGroup<CardPickerItem>[] | null = modelPicker.groups
    ? modelPicker.groups.map((group) => ({ ...group, items: group.items.map(toModelCell) }))
    : null;

  const selectedServerNames = useMemo(
    () => selectedOrder.filter(name => picks[name]?.selected),
    [picks, selectedOrder],
  );
  const selectedServerSet = useMemo(() => new Set(selectedServerNames), [selectedServerNames]);
  const unpickedServers = useMemo(
    () => servers.filter(server => !selectedServerSet.has(server.name)),
    [servers, selectedServerSet],
  );
  const serverPicker = useCardPicker<QuickChatServerOption>('mcp', unpickedServers);
  const toServerCell = (server: QuickChatServerOption): CardPickerItem => ({
    key: server.name,
    content: (
      <ServerCard
        name={server.name}
        shownName={server.shownName}
        status={toCardStatus(server.status)}
        path={server.rootPath || server.serverUrl || server.websocketUrl || ''}
        enabled={!server.disabled}
        transport={toCardTransport(server.transport)}
        folder={server.folder}
        favorite={server.favorite}
        pickerMode
        onClick={() => addServer(server.name)}
      />
    ),
  });
  const serverPickerItems = serverPicker.items.map(toServerCell);
  const serverPickerGroups: CardGroup<CardPickerItem>[] | null = serverPicker.groups
    ? serverPicker.groups.map((group) => ({ ...group, items: group.items.map(toServerCell) }))
    : null;

  const needsFlowName = initialFlowName !== undefined;
  const needsAi = listsLoaded && !loadingLists && !listError && models.length === 0;
  const hasSelectedModel = Boolean(selectedModel);
  const canStart = hasSelectedModel
    && (!needsFlowName || Boolean(flowName.trim()))
    && !starting
    && !loadingLists
    && !listError;

  const handleStart = async () => {
    if (!modelId) {
      setStartError(t('chat.quick.pickModel'));
      return;
    }
    setStarting(true);
    setStartError(null);
    const selectedServers = selectedServerNames.map(name => {
      const pick = picks[name];
      // A materialized subset that still equals every available tool is sent as
      // "all" (enabledTools omitted) to stay robust if the server gains tools.
      const isAll =
        !pick?.tools || (pick.available && pick.tools.size === pick.available.length);
      return isAll ? { name } : { name, enabledTools: [...pick.tools!] };
    });
    try {
      await onStart({
        modelId,
        servers: selectedServers,
        systemPrompt: systemPrompt.trim() || undefined,
        ...(needsFlowName ? { flowName: flowName.trim() } : {}),
      });
    } catch (err) {
      log.warn('Quick chat failed to start', err);
      setStartError(err instanceof Error ? err.message : t('chat.quick.startFailed'));
      setStarting(false);
    }
  };

  return (
    <>
      <Dialog open={open} onClose={starting ? undefined : onClose} maxWidth="sm" fullWidth>
        <DialogHeaderActions
          title={title ?? t('chat.quick.title')}
          onClose={starting ? () => undefined : onClose}
        />
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            {needsAi ? t(needsToolModel ? 'chat.quick.toolModelRequired' : 'chat.quick.noModels') : (helpText ?? t('chat.quick.help'))}
          </Typography>

          {needsAi ? (
            <Button component={Link} href="/models?add=1" variant="contained" fullWidth sx={{ minHeight: 48 }}>
              {t('models.connectAi')}
            </Button>
          ) : (
            <>
              {listError && (
                <Alert severity="error" sx={{ mb: 2 }} action={
                  <Button color="inherit" sx={{ minHeight: 44 }} onClick={() => setListAttempt(attempt => attempt + 1)}>
                    {t('common.tryAgain')}
                  </Button>
                }>{listError}</Alert>
              )}

              {/* Better Model Picker: card-backed selector with search, folders, and favorites */}
              <Box
                sx={(theme) => ({
                  mb: 2,
                  border: `1px solid ${theme.palette.divider}`,
                  borderRadius: 2,
                  overflow: 'hidden',
                  bgcolor: alpha(theme.palette.background.paper, 0.4),
                })}
              >
                <Stack
                  direction="row"
                  sx={{ alignItems: 'center', justifyContent: 'space-between', px: 1.5, py: 0.6 }}
                >
                  <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 700 }}>
                    {t('chat.quick.model')}
                  </Typography>
                  {!lockModelSelection && models.length > 0 && !loadingLists && (
                    <Typography
                      variant="caption"
                      color="primary"
                      sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, fontWeight: 600 }}
                      aria-hidden="true"
                    >
                      <SwapHorizRoundedIcon sx={{ fontSize: 15 }} />
                      {t('chat.quick.changeModel')}
                    </Typography>
                  )}
                </Stack>
                <ButtonBase
                  disabled={loadingLists || lockModelSelection || models.length === 0 || starting}
                  onClick={() => setModelPickerOpen(true)}
                  aria-label={
                    selectedModelLabel
                      ? `${t('chat.quick.model')}: ${selectedModelLabel}`
                      : t('chat.quick.changeModel')
                  }
                  sx={(theme) => ({
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'flex-start',
                    textAlign: 'left',
                    gap: 1,
                    px: 1.5,
                    py: 1.1,
                    borderTop: `1px solid ${theme.palette.divider}`,
                    '&:hover': !lockModelSelection && models.length > 0
                      ? { bgcolor: 'action.hover' }
                      : undefined,
                  })}
                >
                  {loadingLists ? (
                    <>
                      <CircularProgress size={16} />
                      <Typography variant="body2" color="text.secondary">
                        {t('common.loading')}
                      </Typography>
                    </>
                  ) : selectedModel ? (
                    <>
                      <SmartToyRoundedIcon color="primary" fontSize="small" />
                      <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Typography variant="body2" sx={{ fontWeight: 600 }} noWrap>
                          {selectedModelLabel}
                        </Typography>
                      </Box>
                      {selectedProviderLabel && (
                        <Chip size="small" variant="outlined" label={selectedProviderLabel} />
                      )}
                    </>
                  ) : listError ? (
                    <Typography variant="body2" color="text.secondary">
                      {t('chat.quick.pickModel')}
                    </Typography>
                  ) : (
                    <Typography variant="body2" color="text.secondary">
                      {t('chat.quick.noModels')}
                    </Typography>
                  )}
                </ButtonBase>
              </Box>

              {needsFlowName && (
                <TextField
                  fullWidth
                  size="small"
                  label={flowNameLabel}
                  value={flowName}
                  onChange={e => setFlowName(e.target.value)}
                  slotProps={{ htmlInput: { maxLength: 160 } }}
                  required
                  sx={{ mb: 2 }}
                />
              )}

              <TextField
                fullWidth
                size="small"
                multiline
                minRows={2}
                maxRows={6}
                label={t('chat.quick.systemPrompt')}
                placeholder={t('chat.quick.systemPlaceholder')}
                value={systemPrompt}
                onChange={e => setSystemPrompt(e.target.value)}
                slotProps={{ htmlInput: { maxLength: 20_000 } }}
                sx={{ mb: 2 }}
              />

              <Divider sx={{ mb: 1.5 }} />
              <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', mb: 1 }}>
                <Typography variant="subtitle2">
                  {serversLabel ?? t('chat.quick.servers')}
                </Typography>
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<AddRoundedIcon fontSize="small" />}
                  onClick={openServerPicker}
                  disabled={starting || (selectApps && (loadingLists || Boolean(listError) || (serversLoaded && unpickedServers.length === 0)))}
                >
                  {t('chat.quick.addApp')}
                </Button>
              </Stack>

              {selectApps && loadingLists ? (
                <Box sx={{ display: 'flex', justifyContent: 'center', my: 2 }}>
                  <CircularProgress size={22} />
                </Box>
              ) : listError ? null : selectedServerNames.length === 0 ? (
                <Typography variant="body2" color="text.secondary">
                  {selectApps && serversLoaded && servers.length === 0
                    ? (noServersText ?? t('chat.quick.noServers'))
                    : !selectApps
                      ? t('chat.quick.appsDiscoverHint')
                      : (noServersText ?? t('chat.quick.appsDiscoverHint'))}
                </Typography>
              ) : (
                <Stack spacing={1}>
                  {selectedServerNames.map(name => {
                    const pick = picks[name];
                    const available = pick?.available;
                    const activeTools = pick?.tools;
                    const visibleName = shownServerName(servers, name);
                    return (
                      <Box
                        key={name}
                        sx={(theme) => ({
                          border: `1px solid ${theme.palette.divider}`,
                          borderRadius: 2,
                          px: 1.25,
                          py: 0.5,
                        })}
                      >
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                          <HubRoundedIcon color="primary" fontSize="small" />
                          <Typography
                            variant="body2"
                            sx={{ fontWeight: 500, flexGrow: 1, minWidth: 0, overflowWrap: 'anywhere' }}
                          >
                            {visibleName}
                          </Typography>
                          <Chip
                            size="small"
                            variant="outlined"
                            label={
                              !activeTools
                                ? t('chat.quick.allTools')
                                : tp('chat.quick.tool', activeTools.size)
                            }
                          />
                          <Tooltip title={t('chat.quick.customize', { server: visibleName })}>
                            <IconButton
                              size="small"
                              onClick={() => toggleExpand(name)}
                              aria-label={t('chat.quick.customize', { server: visibleName })}
                            >
                              {pick?.expanded ? <ExpandLessIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}
                            </IconButton>
                          </Tooltip>
                          <Tooltip title={t('chat.quick.removeApp', { server: visibleName })}>
                            <IconButton
                              size="small"
                              color="error"
                              onClick={() => removeServer(name)}
                              aria-label={t('chat.quick.removeApp', { server: visibleName })}
                            >
                              <ActionIcon.Delete fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        </Box>
                        <Collapse in={Boolean(pick?.expanded)} unmountOnExit>
                          <Box sx={{ pl: 3, pb: 1, pt: 0.5 }}>
                            {pick?.loading ? (
                              <CircularProgress size={16} />
                            ) : pick?.loadError ? (
                              <Alert severity="error" action={
                                <Button color="inherit" sx={{ minHeight: 44 }} onClick={() => void loadTools(name)}>
                                  {t('common.tryAgain')}
                                </Button>
                              }>{t('chat.quick.toolsLoadFailed')}</Alert>
                            ) : available && available.length > 0 ? (
                              available.map(tool => {
                                const on = activeTools ? activeTools.has(tool) : true;
                                return (
                                  <FormControlLabel
                                    key={tool}
                                    sx={{ display: 'flex' }}
                                    control={
                                      <Checkbox
                                        size="small"
                                        checked={on}
                                        onChange={() => toggleTool(name, tool, available)}
                                      />
                                    }
                                    label={<Typography variant="caption">{tool}</Typography>}
                                  />
                                );
                              })
                            ) : (
                              <Typography variant="caption" color="text.secondary">
                                {available ? t('chat.quick.noTools') : ''}
                              </Typography>
                            )}
                          </Box>
                        </Collapse>
                      </Box>
                    );
                  })}
                </Stack>
              )}

              {startError && <Alert severity="error" sx={{ mt: 2 }}>{startError}</Alert>}
            </>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={starting} sx={{ minHeight: 44 }}>{t('common.cancel')}</Button>
          {!needsAi && (
            <Button
              variant="contained"
              onClick={handleStart}
              disabled={!canStart}
              sx={{ minHeight: 44 }}
              startIcon={starting ? <CircularProgress size={16} color="inherit" /> : undefined}
            >
              {starting
                ? (submittingLabel ?? t('chat.quick.starting'))
                : (submitLabel ?? t('chat.quick.start'))}
            </Button>
          )}
        </DialogActions>
      </Dialog>

      <CardPickerDialog
        open={modelPickerOpen}
        onClose={() => setModelPickerOpen(false)}
        title={t('chat.quick.chooseModelTitle')}
        isLoading={loadingLists}
        emptyMessage={t('flows.process.noModels')}
        searchable
        searchPlaceholder={t('flows.process.searchModels')}
        searchTerm={modelPicker.searchTerm}
        onSearchChange={modelPicker.setSearchTerm}
        columns={{ xs: 12, sm: 6 }}
        items={modelPickerItems}
        groups={modelPickerGroups}
        collapsedKeys={modelPicker.collapsedKeys}
        onToggleGroup={modelPicker.toggleGroup}
      />

      <CardPickerDialog
        open={serverPickerOpen}
        onClose={() => setServerPickerOpen(false)}
        title={t('chat.quick.chooseAppsTitle')}
        description={
          serversError ? (
            <Alert severity="error" action={
              <Button color="inherit" sx={{ minHeight: 44 }} onClick={() => void loadServersLazily()}>
                {t('common.tryAgain')}
              </Button>
            }>{serversError}</Alert>
          ) : undefined
        }
        isLoading={loadingServers}
        emptyMessage={
          serversLoaded && servers.length > 0
            ? t('chat.quick.allAppsAdded')
            : (noServersText ?? t('chat.quick.noServers'))
        }
        searchable
        searchPlaceholder={t('flows.serverTools.searchServers')}
        searchTerm={serverPicker.searchTerm}
        onSearchChange={serverPicker.setSearchTerm}
        columns={{ xs: 12, sm: 6 }}
        items={serverPickerItems}
        groups={serverPickerGroups}
        collapsedKeys={serverPicker.collapsedKeys}
        onToggleGroup={serverPicker.toggleGroup}
      />
    </>
  );
};

export default QuickChatDialog;
