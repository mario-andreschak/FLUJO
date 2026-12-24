"use client";

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Alert,
  Box,
  Button,
  ButtonGroup,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  List,
  ListItemButton,
  ListItemText,
  Stack,
  Tab,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import AccountTreeOutlinedIcon from '@mui/icons-material/AccountTreeOutlined';
import ArrowDropDownRoundedIcon from '@mui/icons-material/ArrowDropDownRounded';
import BoltIcon from '@mui/icons-material/Bolt';
import ForumOutlinedIcon from '@mui/icons-material/ForumOutlined';
import LockOutlinedIcon from '@mui/icons-material/LockOutlined';
import PersonOutlineRoundedIcon from '@mui/icons-material/PersonOutlineRounded';

import FlowSelector from './FlowSelector';
import RemoteAndA2APicker from './RemoteAndA2APicker';
import { modelPickKey, pickRequest, type RemotePick } from './remotePick';
import CardPickerGrid, { type CardPickerItem } from '@/frontend/components/shared/CardPickerGrid';
import ModelCard from '@/frontend/components/models/list/ModelCard';
import { useCardPicker } from '@/frontend/hooks/useCardPicker';
import type { A2APeerView } from '@/shared/types/a2a';
import type { Persona, PersonaComposition } from '@/shared/types/enduringAgent';
import type { FleetProblem, FleetUseResult } from '@/shared/types/fleet';
import type { CreateMeetingParticipantInput } from '@/shared/types/meeting';
import type { Model } from '@/shared/types/model';
import type { CardGroup } from '@/utils/shared/cardGrouping';
import { useChatModels } from './hooks/useChatModels';
import { useKeyedState } from './hooks/useKeyedState';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { FLEET_API, fleetRequest } from '@/frontend/components/Fleet/api';
import FleetProblemAlert from '@/frontend/components/Fleet/FleetProblemAlert';
import { a2aService } from '@/frontend/services/a2a';
import { MeetingRequestError } from '@/frontend/services/meetings';
import { personasService } from '@/frontend/services/personas';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { BIG_TUTORIAL_EVENT, isBigTutorialEvent } from '@/frontend/components/Tour/bigTutorialEvents';

export interface StartConsultPayload {
  ask?: string;
  /** Left out, FLUJO asks the best AI beside the one that answers in the chat. */
  participants?: CreateMeetingParticipantInput[];
}

interface ChatTargetSelectorProps {
  selectedFlowId: string | null;
  selectedPersonaId?: string | null;
  selectedPersonaBehaviorSlotKey?: string | null;
  selectedModelId?: string | null;
  isQuickChat?: boolean;
  onSelectFlow: (flowId: string) => void;
  onSelectPersona: (personaId: string, behaviorSlotKey: string) => void;
  onSelectModel?: (modelId: string) => void;
  /** Shows "Ask another AI"; given while there is a saved chat to ask about. */
  onStartConsult?: (payload: StartConsultPayload) => void | Promise<void>;
  onPersonaNamesLoaded?: (names: Record<string, string>) => void;
  disabled?: boolean;
  compact?: boolean;
  fullScreenPicker?: boolean;
}

interface DraftConsultGuest {
  key: string;
  input: CreateMeetingParticipantInput;
}

const personaCanReceiveChat = (persona: Persona): boolean =>
  persona.provisioningState !== 'pending'
  && persona.lifecycleState !== 'disabled'
  && persona.lifecycleState !== 'error';

function uniqueGuestName(base: string, existing: DraftConsultGuest[]): string {
  const trimmed = base.trim().slice(0, 72) || 'Guest';
  const taken = new Set(existing.map((g) => g.input.name.toLocaleLowerCase()));
  if (!taken.has(trimmed.toLocaleLowerCase())) return trimmed;
  let suffix = 2;
  while (taken.has(`${trimmed} (${suffix})`.toLocaleLowerCase())) suffix += 1;
  return `${trimmed} (${suffix})`;
}

const ChatTargetSelector: React.FC<ChatTargetSelectorProps> = ({
  selectedFlowId,
  selectedPersonaId = null,
  selectedPersonaBehaviorSlotKey = null,
  selectedModelId = null,
  isQuickChat = false,
  onSelectFlow,
  onSelectPersona,
  onSelectModel,
  onStartConsult,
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
  const [pickerMode, setPickerMode] = useState<'switch' | 'consult'>('switch');
  const [consultGuests, setConsultGuests] = useState<DraftConsultGuest[]>([]);
  const [consultAsk, setConsultAsk] = useState('');
  const [consultSubmitting, setConsultSubmitting] = useState(false);
  const [noOtherAI, setNoOtherAI] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [fleetProblem, setFleetProblem] = useState<FleetProblem | null>(null);
  const [pendingRemoteKey, setPendingRemoteKey] = useState<string | null>(null);
  const pickerVisit = useRef(0);

  const [candidatePersona, setCandidatePersona] = useState<Persona | null>(null);
  const [compositionAttempt, setCompositionAttempt] = useState(0);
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
  const [activeTab, setActiveTab] = useState<'agents' | 'personas' | 'models' | 'remote'>('agents');
  const [selectedFlowName, setSelectedFlowName] = useState('');
  const [externalAgentSearch, setExternalAgentSearch] = useState<string | undefined>();
  const [modelsVisit, setModelsVisit] = useState(0);

  const isConsultMode = Boolean(onStartConsult) && pickerMode === 'consult';
  const canPickModels = Boolean(onSelectModel) || isConsultMode;
  const canPickRemote = Boolean(onSelectModel) || isConsultMode;
  const tab =
    (activeTab === 'models' && !canPickModels) || (activeTab === 'remote' && !canPickRemote)
      ? 'agents'
      : activeTab;

  const models = useChatModels(
    selectedModelId || (canPickModels && modelsVisit > 0) ? `${selectedModelId ?? ''}:${modelsVisit}` : null,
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
  }, [selectedBehaviorKey, selectedPersonaId, selectedPersonaBehaviorSlotKey]);

  useEffect(() => {
    const listener = (event: Event) => {
      if (!isBigTutorialEvent(event) || event.detail.type !== 'open-chat-flow-picker') return;
      setPickerMode('switch');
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
    pickerVisit.current += 1;
    setOpen(false);
    setCandidatePersona(null);
    setActionError(null);
    setFleetProblem(null);
    setPendingRemoteKey(null);
  };

  const showTab = (next: typeof activeTab) => {
    setActiveTab(next);
    if (next === 'models') setModelsVisit((visit) => visit + 1);
  };

  const openPicker = (mode: 'switch' | 'consult') => {
    setCandidatePersona(null);
    setActionError(null);
    setFleetProblem(null);
    setNoOtherAI(false);
    setPickerMode(mode);
    if (mode === 'consult') {
      setConsultGuests([]);
      setConsultAsk('');
    }
    showTab(isQuickChat && canPickModels ? 'models' : 'agents');
    setExternalAgentSearch(undefined);
    setOpen(true);
  };

  const toggleConsultGuest = (key: string, build: (current: DraftConsultGuest[]) => CreateMeetingParticipantInput) => {
    setConsultGuests((prev) => {
      if (prev.some((g) => g.key === key)) {
        return prev.filter((g) => g.key !== key);
      }
      return [...prev, { key, input: build(prev) }];
    });
  };

  const chooseFlow = (flowId: string, flowName?: string) => {
    if (isConsultMode) {
      toggleConsultGuest(`flow:${flowId}`, (prev) => ({
        name: uniqueGuestName(flowName || flowId, prev),
        flowId,
      }));
      return;
    }
    onSelectFlow(flowId);
    closePicker();
  };

  const choosePersonaBehavior = (behaviorSlotKey: string, behaviorName?: string) => {
    if (!candidatePersona) return;
    if (isConsultMode) {
      const label = behaviorSlotKey === 'primary'
        ? candidatePersona.name
        : `${candidatePersona.name} · ${behaviorName || behaviorSlotKey}`;
      const key = `persona:${candidatePersona.id}`;
      setConsultGuests((prev) => {
        const others = prev.filter((guest) => guest.key !== key);
        if (prev.some((guest) => guest.key === key && guest.input.behaviorSlotKey === behaviorSlotKey)) return others;
        return [...others, {
          key,
          input: {
            name: uniqueGuestName(label, others),
            personaId: candidatePersona.id,
            behaviorSlotKey,
            ...(behaviorName ? { behaviorName } : {}),
          },
        }];
      });
      setCandidatePersona(null);
      return;
    }
    onSelectPersona(candidatePersona.id, behaviorSlotKey);
    closePicker();
  };

  const chooseModel = (modelId: string) => {
    if (isConsultMode) {
      const found = models.all.find((m) => m.id === modelId);
      const label = found?.displayName || found?.name || modelId;
      toggleConsultGuest(modelPickKey(modelId), (prev) => ({
        name: uniqueGuestName(label, prev),
        modelId,
      }));
      return;
    }
    onSelectModel?.(modelId);
    closePicker();
  };

  const inviteRemote = (pick: RemotePick) => toggleConsultGuest(pick.key, (prev) => ({
    name: uniqueGuestName(pick.name, prev),
    ...pickRequest(pick.input),
  }));

  const chooseA2A = async (pick: RemotePick, peer: A2APeerView) => {
    if (isConsultMode) {
      inviteRemote(pick);
      return;
    }
    if (pendingRemoteKey) return;
    const visit = pickerVisit.current;
    setActionError(null);
    setPendingRemoteKey(pick.key);
    try {
      // Checking an agent brings back its AI here when somebody deleted that one.
      const { localModelId } = peer.localModelId ? peer : await a2aService.refreshPeer(peer.id);
      if (visit === pickerVisit.current && localModelId) chooseModel(localModelId);
    } catch (cause) {
      if (visit === pickerVisit.current) setActionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (visit === pickerVisit.current) setPendingRemoteKey(null);
    }
  };

  const chooseFleet = async (pick: RemotePick) => {
    if (isConsultMode) {
      inviteRemote(pick);
      return;
    }
    if (pick.input.modelId) {
      chooseModel(pick.input.modelId);
      return;
    }
    if (!pick.input.fleet || pendingRemoteKey) return;
    const { machineId, target, targetKind } = pick.input.fleet;
    const visit = pickerVisit.current;
    setFleetProblem(null);
    setPendingRemoteKey(pick.key);
    const result = await fleetRequest<FleetUseResult>(withWorkspaceUrl(FLEET_API.machineUse(machineId)), {
      method: 'POST', body: { kind: targetKind, id: target }, timeoutMs: 60_000,
    }, t);
    if (visit !== pickerVisit.current) return;
    setPendingRemoteKey(null);
    if (result.ok) chooseModel(result.data.localId);
    else setFleetProblem(result.problem);
  };

  const startConsult = async (payload: StartConsultPayload) => {
    if (!onStartConsult || consultSubmitting) return;
    setConsultSubmitting(true);
    setActionError(null);
    try {
      await onStartConsult(payload);
      closePicker();
    } catch (err) {
      if (!open) openPicker('consult');
      if (err instanceof MeetingRequestError && err.code === 'no_other_ai') setNoOtherAI(true);
      else setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setConsultSubmitting(false);
    }
  };

  const pickedKeys = new Set(
    isConsultMode ? consultGuests.map((guest) => guest.key) : selectedModelId ? [modelPickKey(selectedModelId)] : [],
  );
  const guestFlowIds = new Set(consultGuests.flatMap((guest) => (guest.input.flowId ? [guest.input.flowId] : [])));

  const modelPicker = useCardPicker<Model>('models', models.selectable);
  const toModelCell = (model: Model): CardPickerItem => ({
    key: model.id,
    content: (
      <ModelCard
        model={model}
        selectable
        selectionMode={isConsultMode ? 'multiple' : 'single'}
        selected={
          isConsultMode
            ? consultGuests.some((g) => g.key === modelPickKey(model.id))
            : model.id === selectedModelId
        }
        onSelect={chooseModel}
      />
    ),
  });
  const modelPickerItems = modelPicker.items.map(toModelCell);
  const modelPickerGroups: CardGroup<CardPickerItem>[] | null = modelPicker.groups
    ? modelPicker.groups.map((group) => ({ ...group, items: group.items.map(toModelCell) }))
    : null;

  const chooseTargetLabel = t(onSelectModel ? 'chat.target.chooseTargetOrModel' : 'chat.target.chooseTarget');

  const renderMainButton = () => {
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
      <Tooltip title={chooseTargetLabel}>
        <Box component="span" sx={{ display: 'inline-flex', minWidth: 0, maxWidth: '100%' }}>
          <Button
            data-tour="chat-flow-picker-button"
            variant="outlined"
            size={compact ? 'small' : 'medium'}
            startIcon={isQuickChat ? <BoltIcon /> : <AccountTreeOutlinedIcon />}
            disabled={disabled}
            onClick={() => openPicker('switch')}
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
        </Box>
      </Tooltip>
    );
  };

  const asking = consultSubmitting && !open;
  const cannotAsk = disabled || asking;

  return (
    <Box sx={{ minWidth: 0 }}>
      <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', minWidth: 0 }}>
        {renderMainButton()}
        {onStartConsult && (
          <ButtonGroup variant="text" color="inherit" size={compact ? 'small' : 'medium'} disabled={cannotAsk} aria-label={t('chat.consult.askAnother')} sx={{ flexShrink: 0 }}>
            <Tooltip describeChild title={cannotAsk ? '' : t('chat.consult.askAnotherHelp')}>
              <Button
                data-testid="chat-second-opinion-button"
                startIcon={asking ? <CircularProgress size={16} color="inherit" /> : <ForumOutlinedIcon fontSize="small" />}
                onClick={() => { void startConsult({}); }}
                sx={{ textTransform: 'none', whiteSpace: 'nowrap', ...(compact && { minHeight: 36 }) }}
              >
                {t('chat.consult.askAnother')}
              </Button>
            </Tooltip>
            <Tooltip title={cannotAsk ? '' : t('chat.consult.chooseWho')}>
              <Button aria-label={t('chat.consult.chooseWho')} aria-haspopup="dialog" onClick={() => openPicker('consult')} sx={{ px: 0.25 }}>
                <ArrowDropDownRoundedIcon />
              </Button>
            </Tooltip>
          </ButtonGroup>
        )}
      </Stack>

      <Dialog
        open={open}
        onClose={closePicker}
        fullScreen={fullScreenPicker}
        fullWidth
        maxWidth="md"
        keepMounted
      >
        <DialogTitle>{isConsultMode ? t('chat.consult.chooseWho') : chooseTargetLabel}</DialogTitle>

        {isConsultMode && (
          <Box sx={{ px: { xs: 2, sm: 3 }, pb: 1.5 }}>
            <Stack spacing={1} sx={{ pt: 0.75 }}>
              <TextField
                size="small"
                fullWidth
                multiline
                maxRows={8}
                label={t('chat.consult.askPlaceholder')}
                value={consultAsk}
                onChange={(e) => setConsultAsk(e.target.value)}
              />
              {consultGuests.length === 0 ? !noOtherAI && (
                <Typography variant="body2" color="text.secondary">{t('chat.consult.nobodyChosen')}</Typography>
              ) : (
                <Stack direction="row" spacing={0.75} useFlexGap role="group" aria-label={t('chat.consult.chosen')} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                  {consultGuests.map((g) => (
                    <Chip
                      key={g.key}
                      size="small"
                      label={g.input.name}
                      onDelete={() => setConsultGuests((prev) => prev.filter((item) => item.key !== g.key))}
                    />
                  ))}
                </Stack>
              )}
            </Stack>
          </Box>
        )}

        <Box sx={{ borderBottom: 1, borderColor: 'divider', px: { xs: 1, sm: 3 } }}>
          <Tabs
            value={tab}
            onChange={(_event, value: typeof activeTab) => showTab(value)}
            aria-label={t('chat.target.tabs')}
            variant="scrollable"
            scrollButtons="auto"
          >
            <Tab value="agents" label={t('chat.target.agents')} />
            <Tab value="personas" label={t('chat.target.personas')} />
            {canPickModels && <Tab value="models" label={t('chat.target.models')} />}
            {canPickRemote && <Tab value="remote" label={t('chat.target.remote')} />}
          </Tabs>
        </Box>

        <DialogContent dividers sx={{ p: { xs: 2, sm: 3 } }}>
          {noOtherAI && (
            <Alert
              severity="info"
              sx={{ mb: 2 }}
              action={<Button component={Link} href="/models?add=1" size="small" color="inherit" onClick={closePicker}>{t('models.connectAi')}</Button>}
            >
              {t('chat.consult.noOtherAI')}
            </Alert>
          )}
          {actionError && (
            <Alert severity="error" sx={{ mb: 2 }} onClose={() => setActionError(null)}>
              {t('chat.remote.failed', { error: actionError })}
            </Alert>
          )}
          {fleetProblem && <Box sx={{ mb: 2 }}><FleetProblemAlert problem={fleetProblem} /></Box>}
          {tab === 'agents' ? (
            <Box>
              {!isConsultMode && (
                <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                  {t('chat.selector.dialogHelp')}
                </Typography>
              )}
              <FlowSelector
                embedded
                selectedFlowId={isQuickChat || isConsultMode ? null : selectedFlowId}
                selectedFlowIds={isConsultMode ? guestFlowIds : undefined}
                onSelectFlow={chooseFlow}
                externalSearchTerm={externalAgentSearch}
                onSelectedFlowNameChange={setSelectedFlowName}
              />
            </Box>
          ) : tab === 'remote' ? (
            <RemoteAndA2APicker
              purpose={isConsultMode ? 'guests' : 'lead'}
              pickedKeys={pickedKeys}
              pendingKey={pendingRemoteKey}
              onPickA2A={(pick, peer) => { void chooseA2A(pick, peer); }}
              onPickFleet={(pick) => { void chooseFleet(pick); }}
              disabled={consultSubmitting}
            />
          ) : tab === 'models' ? (
            <Box>
              {!isConsultMode && (
                <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                  {t('chat.target.chooseModel')}
                </Typography>
              )}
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
                            onClick={() => choosePersonaBehavior(behavior.slotKey, behavior.name)}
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
                    selected={
                      isConsultMode
                        ? consultGuests.some((g) => g.key === `persona:${persona.id}`)
                        : persona.id === selectedPersonaId
                    }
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
          {isConsultMode && (
            <Button
              variant="contained"
              disabled={consultSubmitting}
              onClick={() => {
                const ask = consultAsk.trim();
                void startConsult({
                  ...(ask ? { ask } : {}),
                  ...(consultGuests.length > 0 ? { participants: consultGuests.map(({ input }) => input) } : {}),
                });
              }}
            >
              {consultSubmitting && <CircularProgress size={14} color="inherit" sx={{ mr: 1 }} />}
              {t('chat.consult.start')}
            </Button>
          )}
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default ChatTargetSelector;
