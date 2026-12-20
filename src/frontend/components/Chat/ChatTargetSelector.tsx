"use client";

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  List,
  ListItemButton,
  ListItemText,
  Tab,
  Tabs,
  Tooltip,
  Typography,
} from '@mui/material';
import AccountTreeOutlinedIcon from '@mui/icons-material/AccountTreeOutlined';
import BoltIcon from '@mui/icons-material/Bolt';
import PersonOutlineRoundedIcon from '@mui/icons-material/PersonOutlineRounded';
import LockOutlinedIcon from '@mui/icons-material/LockOutlined';

import FlowSelector from './FlowSelector';
import CardPickerGrid, { type CardPickerItem } from '@/frontend/components/shared/CardPickerGrid';
import ModelCard from '@/frontend/components/models/list/ModelCard';
import { useCardPicker } from '@/frontend/hooks/useCardPicker';
import type { Model } from '@/shared/types/model';
import type { CardGroup } from '@/utils/shared/cardGrouping';
import { useChatModels } from './hooks/useChatModels';
import { useKeyedState } from './hooks/useKeyedState';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { Persona, PersonaComposition } from '@/shared/types/enduringAgent';
import { BIG_TUTORIAL_EVENT, isBigTutorialEvent } from '@/frontend/components/Tour/bigTutorialEvents';

interface ChatTargetSelectorProps {
  selectedFlowId: string | null;
  selectedPersonaId?: string | null;
  selectedPersonaBehaviorSlotKey?: string | null;
  /** Currently bound model id when the conversation is a Quick Chat. */
  selectedModelId?: string | null;
  /** True when the active conversation is a Quick Chat (model-backed snapshot). */
  isQuickChat?: boolean;
  onSelectFlow: (flowId: string) => void;
  onSelectPersona: (personaId: string, behaviorSlotKey: string) => void;
  /** When provided, shows the Models tab to start/switch a Quick Chat directly. */
  onSelectModel?: (modelId: string) => void;
  /** Share the existing workspace lookup with the conversation sidebar. */
  onPersonaNamesLoaded?: (names: Record<string, string>) => void;
  disabled?: boolean;
  compact?: boolean;
  fullScreenPicker?: boolean;
}

const personaCanReceiveChat = (persona: Persona): boolean =>
  persona.provisioningState !== 'pending'
  && persona.lifecycleState !== 'disabled'
  && persona.lifecycleState !== 'error';

const ChatTargetSelector: React.FC<ChatTargetSelectorProps> = ({
  selectedFlowId,
  selectedPersonaId = null,
  selectedPersonaBehaviorSlotKey = null,
  selectedModelId = null,
  isQuickChat = false,
  onSelectFlow,
  onSelectPersona,
  onSelectModel,
  onPersonaNamesLoaded,
  disabled = false,
  compact = false,
  fullScreenPicker = false,
}) => {
  const { t } = useI18n();
  const [personas, setPersonas] = useState<Persona[]>([]);
  const fetchAvailable = typeof fetch === 'function';
  const [listLoading, setLoading] = useState(fetchAvailable);
  const [listError, setError] = useState<string | null>(null);
  const loading = fetchAvailable && listLoading;
  const error = fetchAvailable ? listError : t('chat.target.loadFailed');
  const [open, setOpen] = useState(false);
  const [candidatePersona, setCandidatePersona] = useState<Persona | null>(null);
  const [compositionAttempt, setCompositionAttempt] = useState(0);
  // Picking a persona (or retrying) loads its behaviors from scratch.
  const compositionKey = candidatePersona ? `${candidatePersona.id}\u0000${compositionAttempt}` : null;
  const [candidateComposition, setCandidateComposition] = useKeyedState<PersonaComposition | null>(compositionKey, null);
  const [compositionLoading, setCompositionLoading] = useKeyedState(compositionKey, compositionKey !== null);
  const [compositionError, setCompositionError] = useKeyedState<string | null>(compositionKey, null);
  const selectedBehaviorKey = selectedPersonaId
    && selectedPersonaBehaviorSlotKey
    && selectedPersonaBehaviorSlotKey !== 'primary'
    ? `${selectedPersonaId}\u0000${selectedPersonaBehaviorSlotKey}`
    : null;
  const [selectedBehaviorName, setSelectedBehaviorName] = useKeyedState<string | null>(selectedBehaviorKey, null);
  const [activeTab, setActiveTab] = useState<'agents' | 'personas' | 'models'>('agents');
  const [selectedFlowName, setSelectedFlowName] = useState('');
  const [externalAgentSearch, setExternalAgentSearch] = useState<string | undefined>();
  const [modelsVisit, setModelsVisit] = useState(0);
  const tab = activeTab === 'models' && !onSelectModel ? 'agents' : activeTab;
  const models = useChatModels(
    selectedModelId || (onSelectModel && modelsVisit > 0) ? `${selectedModelId ?? ''}:${modelsVisit}` : null,
  );

  useEffect(() => {
    if (!fetchAvailable) return undefined;
    const controller = new AbortController();
    fetch(withWorkspaceUrl('/v1/personas'), { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Persona list failed (${response.status})`);
        return response.json() as Promise<Persona[]>;
      })
      .then((items) => {
        if (controller.signal.aborted) return;
        const loaded = Array.isArray(items) ? items : [];
        setPersonas(loaded);
        setError(null);
        onPersonaNamesLoaded?.(Object.fromEntries(loaded.map(({ id, name }) => [id, name])));
      })
      .catch((cause) => {
        if (!controller.signal.aborted && (cause as { name?: string })?.name !== 'AbortError') {
          setPersonas([]);
          onPersonaNamesLoaded?.({});
          setError(t('chat.target.loadFailed'));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [fetchAvailable, t, onPersonaNamesLoaded]);

  useEffect(() => {
    if (!candidatePersona) return undefined;
    let cancelled = false;
    void personasService.getComposition(candidatePersona.id)
      .then((composition) => {
        if (!cancelled) setCandidateComposition(composition);
      })
      .catch(() => {
        if (!cancelled) setCompositionError(t('chat.target.behaviorsLoadFailed'));
      })
      .finally(() => {
        if (!cancelled) setCompositionLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [compositionKey, t]);

  useEffect(() => {
    if (!selectedBehaviorKey || !selectedPersonaId) return undefined;
    let cancelled = false;
    void personasService.getComposition(selectedPersonaId)
      .then((composition) => {
        if (cancelled) return;
        setSelectedBehaviorName(
          composition.behaviorCards.find(
            (behavior) => behavior.slotKey === selectedPersonaBehaviorSlotKey,
          )?.name ?? null,
        );
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [selectedBehaviorKey]);

  useEffect(() => {
    const listener = (event: Event) => {
      if (!isBigTutorialEvent(event) || event.detail.type !== 'open-chat-flow-picker') return;
      setActiveTab('agents');
      setExternalAgentSearch(event.detail.query);
      setOpen(true);
    };
    window.addEventListener(BIG_TUTORIAL_EVENT, listener);
    return () => window.removeEventListener(BIG_TUTORIAL_EVENT, listener);
  }, []);

  const availablePersonas = useMemo(
    () => personas.filter(personaCanReceiveChat),
    [personas],
  );
  const selectedPersona = personas.find((persona) => persona.id === selectedPersonaId);
  const selectedModel = models.all.find((model) => model.id === selectedModelId);
  const selectedModelLabel = selectedModel?.displayName || selectedModel?.name || '';

  const closePicker = () => {
    setOpen(false);
    setCandidatePersona(null);
  };

  const showTab = (next: typeof activeTab) => {
    setActiveTab(next);
    if (next === 'models') setModelsVisit((visit) => visit + 1);
  };

  const openPicker = () => {
    setCandidatePersona(null);
    showTab(isQuickChat && onSelectModel ? 'models' : 'agents');
    setExternalAgentSearch(undefined);
    setOpen(true);
  };

  const chooseFlow = (flowId: string) => {
    onSelectFlow(flowId);
    closePicker();
  };

  const choosePersonaBehavior = (behaviorSlotKey: string) => {
    if (!candidatePersona) return;
    onSelectPersona(candidatePersona.id, behaviorSlotKey);
    closePicker();
  };

  const chooseModel = (modelId: string) => {
    onSelectModel?.(modelId);
    closePicker();
  };

  const modelPicker = useCardPicker<Model>('models', models.selectable);
  const toModelCell = (model: Model): CardPickerItem => ({
    key: model.id,
    content: (
      <ModelCard
        model={model}
        selectable
        selected={model.id === selectedModelId}
        onSelect={chooseModel}
      />
    ),
  });
  const modelPickerItems = modelPicker.items.map(toModelCell);
  const modelPickerGroups: CardGroup<CardPickerItem>[] | null = modelPicker.groups
    ? modelPicker.groups.map((group) => ({ ...group, items: group.items.map(toModelCell) }))
    : null;

  const chooseTargetLabel = t(onSelectModel ? 'chat.target.chooseTargetOrModel' : 'chat.target.chooseTarget');

  if (selectedPersonaId) {
    const personaLabel = selectedPersona?.name ?? t('chat.target.persona');
    const behaviorLabel = selectedPersonaBehaviorSlotKey === 'primary'
      ? t('chat.target.mainRole')
      : selectedBehaviorName ?? t('chat.target.specialistBehavior');
    const label = selectedPersonaBehaviorSlotKey
      ? `${personaLabel} · ${behaviorLabel}`
      : personaLabel;
    return (
      <Tooltip title={t('chat.target.locked')}>
        <Box component="span" sx={{ display: 'inline-flex', minWidth: 0, maxWidth: '100%' }}>
          <Button
            variant="outlined"
            size={compact ? 'small' : 'medium'}
            startIcon={<PersonOutlineRoundedIcon />}
            endIcon={<LockOutlinedIcon fontSize="small" />}
            disabled
            sx={{ textTransform: 'none', maxWidth: '100%', minWidth: 0 }}
          >
            <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {label}
            </Box>
          </Button>
        </Box>
      </Tooltip>
    );
  }

  return (
    <Box sx={{ minWidth: 0 }}>
      <Tooltip title={chooseTargetLabel}>
        <span>
          <Button
            data-tour="chat-flow-picker-button"
            variant="outlined"
            size={compact ? 'small' : 'medium'}
            startIcon={isQuickChat ? <BoltIcon /> : <AccountTreeOutlinedIcon />}
            disabled={disabled}
            onClick={openPicker}
            sx={{
              textTransform: 'none',
              maxWidth: '100%',
              minWidth: 0,
              ...(compact && { minHeight: 36, px: 1.25 }),
            }}
          >
            <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {isQuickChat
                ? (selectedModelLabel || t('chat.page.quickChat'))
                : selectedFlowId
                  ? selectedFlowName || t('chat.selector.title')
                  : chooseTargetLabel}
            </Box>
          </Button>
        </span>
      </Tooltip>

      <Dialog
        open={open}
        onClose={closePicker}
        fullScreen={fullScreenPicker}
        fullWidth
        maxWidth="md"
        keepMounted
      >
        <DialogTitle>{chooseTargetLabel}</DialogTitle>
        <Box sx={{ borderBottom: 1, borderColor: 'divider', px: { xs: 1, sm: 3 } }}>
          <Tabs
            value={tab}
            onChange={(_event, value: typeof activeTab) => showTab(value)}
            aria-label={t('chat.target.tabs')}
          >
            <Tab value="agents" label={t('chat.target.agents')} />
            <Tab value="personas" label={t('chat.target.personas')} />
            {onSelectModel && <Tab value="models" label={t('chat.target.models')} />}
          </Tabs>
        </Box>
        <DialogContent dividers sx={{ p: { xs: 2, sm: 3 } }}>
          {tab === 'agents' ? (
            <Box>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                {t('chat.selector.dialogHelp')}
              </Typography>
              <FlowSelector
                embedded
                selectedFlowId={isQuickChat ? null : selectedFlowId}
                onSelectFlow={chooseFlow}
                externalSearchTerm={externalAgentSearch}
                onSelectedFlowNameChange={setSelectedFlowName}
              />
            </Box>
          ) : tab === 'models' ? (
            <Box>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                {t('chat.target.chooseModel')}
              </Typography>
              {models.failed ? (
                <Alert
                  severity="error"
                  action={(
                    <Button color="inherit" size="small" onClick={models.retry}>
                      {t('chat.target.retry')}
                    </Button>
                  )}
                >
                  {t('chat.target.modelsLoadFailed')}
                </Alert>
              ) : !models.loading && models.selectable.length === 0 ? (
                <Box sx={{ py: 2 }}>
                  <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                    {t(models.all.length > 0 ? 'chat.quick.toolModelRequired' : 'chat.quick.noModels')}
                  </Typography>
                  <Button component={Link} href="/models?add=1" variant="contained" onClick={closePicker}>
                    {t('models.connectAi')}
                  </Button>
                </Box>
              ) : (
                <CardPickerGrid
                  isLoading={models.loading}
                  loadingMessage={t('chat.target.loadingModels')}
                  emptyMessage={t('chat.quick.noModels')}
                  searchable
                  searchPlaceholder={t('models.searchPlaceholder')}
                  searchTerm={modelPicker.searchTerm}
                  onSearchChange={modelPicker.setSearchTerm}
                  items={modelPickerItems}
                  groups={modelPickerGroups}
                  collapsedKeys={modelPicker.collapsedKeys}
                  onToggleGroup={modelPicker.toggleGroup}
                />
              )}
            </Box>
          ) : candidatePersona ? (
            <Box>
              <Typography variant="h6" sx={{ mb: 1 }}>
                {t('chat.target.chooseHow', { persona: candidatePersona.name })}
              </Typography>
              <Button
                size="small"
                onClick={() => setCandidatePersona(null)}
                sx={{ mb: 1.5, textTransform: 'none' }}
              >
                {t('chat.target.backToPersonas')}
              </Button>
              {compositionLoading ? (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, py: 3 }}>
                  <CircularProgress size={20} />
                  <Typography color="text.secondary">{t('chat.target.loadingBehaviors')}</Typography>
                </Box>
              ) : compositionError ? (
                <Alert
                  severity="error"
                  action={(
                    <Button color="inherit" size="small" onClick={() => setCompositionAttempt((value) => value + 1)}>
                      {t('chat.target.retry')}
                    </Button>
                  )}
                >
                  {compositionError}
                </Alert>
              ) : candidateComposition ? (
                <>
                  <List disablePadding>
                    <ListItemButton
                      onClick={() => choosePersonaBehavior('primary')}
                      disabled={candidateComposition.core?.readiness.state !== 'ready'}
                    >
                      <ListItemText
                        primary={t('chat.target.mainRole')}
                        secondary={candidateComposition.core?.readiness.state === 'ready'
                          ? t('chat.target.mainRoleHelp')
                          : t('chat.target.notReady')}
                      />
                      <Chip size="small" label={t('chat.target.recommended')} color="primary" variant="outlined" />
                    </ListItemButton>
                  </List>
                  <Typography variant="subtitle2" sx={{ mt: 2.5, mb: 0.5 }}>
                    {t('chat.target.specialistBehaviors')}
                  </Typography>
                  <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                    {t('chat.target.specialistHelp')}
                  </Typography>
                  {candidateComposition.behaviorCards.length === 0 ? (
                    <Typography color="text.secondary">{t('chat.target.noBehaviors')}</Typography>
                  ) : (
                    <List disablePadding>
                      {[...candidateComposition.behaviorCards]
                        .sort((left, right) => left.order - right.order)
                        .map((behavior) => (
                          <ListItemButton
                            key={behavior.ref}
                            onClick={() => choosePersonaBehavior(behavior.slotKey)}
                            disabled={behavior.readiness.state !== 'ready'}
                          >
                            <ListItemText
                              primary={behavior.name}
                              secondary={behavior.readiness.state === 'ready'
                                ? behavior.description || t('chat.target.specialistBehavior')
                                : t('chat.target.notReady')}
                            />
                          </ListItemButton>
                        ))}
                    </List>
                  )}
                </>
              ) : null}
            </Box>
          ) : loading ? (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, py: 3 }}>
              <CircularProgress size={20} />
              <Typography color="text.secondary">{t('chat.target.loading')}</Typography>
            </Box>
          ) : error ? (
            <Alert severity="error">{error}</Alert>
          ) : availablePersonas.length === 0 ? (
            <Typography color="text.secondary">{t('chat.target.empty')}</Typography>
          ) : (
            <Box>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                {t('chat.target.choosePersona')}
              </Typography>
              <List disablePadding>
                {availablePersonas.map((persona) => (
                  <ListItemButton
                    key={persona.id}
                    onClick={() => setCandidatePersona(persona)}
                    selected={persona.id === selectedPersonaId}
                  >
                    <PersonOutlineRoundedIcon sx={{ mr: 1.5, color: 'primary.main' }} />
                    <ListItemText primary={persona.name} secondary={persona.mission || undefined} />
                  </ListItemButton>
                ))}
              </List>
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={closePicker}>{t('common.cancel')}</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default ChatTargetSelector;
