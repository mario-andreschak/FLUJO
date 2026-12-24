"use client";

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Avatar,
  Box,
  Button,
  Card,
  CardActionArea,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControl,
  FormControlLabel,
  FormLabel,
  IconButton,
  InputLabel,
  MenuItem,
  Paper,
  Radio,
  RadioGroup,
  Select,
  Slider,
  Stack,
  Step,
  StepLabel,
  Stepper,
  TextField,
  Tooltip,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import {
  AttachFileRounded,
  AutoAwesomeRounded,
  CloseRounded,
  DescriptionRounded,
  GroupsRounded,
  HowToVoteRounded,
  PersonRounded,
  ShieldRounded,
} from '@mui/icons-material';
import { distinctFlowNames } from '@/utils/shared/distinctNames';
import type { Flow } from '@/shared/types/flow';
import type { ModelMediaPart } from '@/shared/types/model/media';
import type { Persona, PersonaComposition } from '@/shared/types/enduringAgent';
import type {
  CreateMeetingInput,
  MeetingA2AParticipantTarget,
  MeetingFleetParticipantTarget,
  MeetingModeratorMode,
  MeetingPolicy,
} from '@/shared/types/meeting';
import RemoteAndA2APicker from '@/frontend/components/Chat/RemoteAndA2APicker';
import { modelPickKey, pickKeyOf, pickRequest, savedModelPick, type RemotePick } from '@/frontend/components/Chat/remotePick';
import { useChatModels } from '@/frontend/components/Chat/hooks/useChatModels';
import ModelCard from '@/frontend/components/models/list/ModelCard';
import { flowService } from '@/frontend/services/flow';
import { personasService } from '@/frontend/services/personas';
import { useI18n } from '@/frontend/contexts/I18nContext';
import CardPickerGrid from '@/frontend/components/shared/CardPickerGrid';
import FlowCard from '@/frontend/components/Flow/FlowDashboard/FlowCard';
import DialogHeaderActions from '@/frontend/components/shared/DialogHeaderActions';
import { meetingParticipantSourceLabel } from './meetingParticipantPresentation';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';

interface MeetingWizardProps {
  open: boolean;
  submitting?: boolean;
  error?: string | null;
  initialInput?: CreateMeetingInput | null;
  onClose: () => void;
  onSubmit: (input: CreateMeetingInput) => void | Promise<void>;
}

interface DraftParticipant {
  id: string;
  flowId?: string;
  personaId?: string;
  modelId?: string;
  fleet?: MeetingFleetParticipantTarget;
  a2a?: MeetingA2AParticipantTarget;
  behaviorSlotKey?: string;
  behaviorName?: string;
  sourceName: string;
  name: string;
}

type ParticipantSource = 'persona' | 'flow' | 'model' | 'remote';

interface PersonaSkillsState {
  loading: boolean;
  composition?: PersonaComposition;
  error?: string;
}

const makeId = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `participant-${Date.now()}-${Math.random().toString(36).slice(2)}`;
};

/** Concurrency suggested for a meeting: the saved policy, or one slot per participant up to four. */
const suggestedConcurrency = (input: CreateMeetingInput | null | undefined, participantCount: number) =>
  input?.policy?.concurrencyLimit ?? Math.max(1, Math.min(4, participantCount || 1));

/** The form a wizard opens with, empty or seeded from `input`. */
function draftFromInput(input: CreateMeetingInput | null | undefined) {
  const participants: DraftParticipant[] = input?.participants.map((participant) => ({
    id: participant.id ?? makeId(),
    flowId: participant.flowId,
    personaId: participant.personaId,
    modelId: participant.modelId,
    fleet: participant.fleet,
    a2a: participant.a2a,
    behaviorSlotKey: participant.behaviorSlotKey === 'primary'
      ? undefined
      : participant.behaviorSlotKey,
    behaviorName: participant.behaviorName,
    sourceName: participant.name,
    name: participant.name,
  })) ?? [];
  const first = input?.participants[0];
  const participantSource: ParticipantSource = !first || input?.participants.some((participant) => participant.personaId)
    ? 'persona'
    : first.fleet || first.a2a ? 'remote' : first.modelId ? 'model' : 'flow';
  return {
    title: input?.title ?? '',
    openingPrompt: input?.openingPrompt ?? '',
    openingMedia: input?.openingMedia?.map((part) => ({ ...part })) ?? [],
    participants,
    participantSource,
    moderatorMode: input?.policy?.moderatorMode ?? 'none',
    moderatorParticipantId: input?.moderatorParticipantId ?? '',
    maxRounds: input?.policy?.maxRounds ?? 6,
    concurrencyLimit: suggestedConcurrency(input, participants.length),
    finishThreshold: input?.policy?.finishThreshold ?? 'majority',
    errorStrategy: input?.policy?.errorStrategy ?? 'collect-all',
  };
}

/** Copies the current name of each participant's source (an agent or a Persona) onto the participant. */
function withSourceNames(
  participants: DraftParticipant[],
  sources: Array<{ id: string; name: string }>,
  sourceId: (participant: DraftParticipant) => string | undefined,
): DraftParticipant[] {
  return participants.map((participant) => {
    const sourceName = sources.find((source) => source.id === sourceId(participant))?.name;
    return sourceName ? { ...participant, sourceName } : participant;
  });
}

const CLOSED = Symbol('closed');

const modeIcons = {
  none: GroupsRounded,
  bookends: PersonRounded,
  facilitated: AutoAwesomeRounded,
} satisfies Record<MeetingModeratorMode, typeof GroupsRounded>;

export default function MeetingWizard({
  open,
  submitting = false,
  error,
  initialInput,
  onClose,
  onSubmit,
}: MeetingWizardProps) {
  const { t, locale } = useI18n();
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const [openingDraft] = useState(() => draftFromInput(open ? initialInput : undefined));
  const [step, setStep] = useState(0);
  const [participantSource, setParticipantSource] = useState<ParticipantSource>(openingDraft.participantSource);
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [personasLoading, setPersonasLoading] = useState(open);
  const [personasLoadError, setPersonasLoadError] = useState<string | null>(null);
  const [personaSkills, setPersonaSkills] = useState<Record<string, PersonaSkillsState>>({});
  const startedSkillLoads = useRef(new WeakSet<PersonaSkillsState>());
  const [flows, setFlows] = useState<Flow[]>([]);
  const flowNames = useMemo(() => distinctFlowNames(flows), [flows]);
  const [flowsLoading, setFlowsLoading] = useState(open);
  const [flowLoadError, setFlowLoadError] = useState<string | null>(null);
  const models = useChatModels(open && participantSource === 'model' ? 'meeting' : null);
  const [title, setTitle] = useState(openingDraft.title);
  const [openingPrompt, setOpeningPrompt] = useState(openingDraft.openingPrompt);
  const [openingMedia, setOpeningMedia] = useState<ModelMediaPart[]>(openingDraft.openingMedia);
  const [participants, setParticipants] = useState<DraftParticipant[]>(openingDraft.participants);
  const [moderatorMode, setModeratorMode] = useState<MeetingModeratorMode>(openingDraft.moderatorMode);
  const [moderatorParticipantId, setModeratorParticipantId] = useState(openingDraft.moderatorParticipantId);
  const [maxRounds, setMaxRounds] = useState(openingDraft.maxRounds);
  const [concurrencyLimit, setConcurrencyLimit] = useState(openingDraft.concurrencyLimit);
  const [finishThreshold, setFinishThreshold] = useState<MeetingPolicy['finishThreshold']>(openingDraft.finishThreshold);
  const [errorStrategy, setErrorStrategy] = useState<MeetingPolicy['errorStrategy']>(openingDraft.errorStrategy);

  // Opening the wizard (or another language while open) loads Personas and agents again.
  useResetOnChange(open ? locale : CLOSED, (key) => {
    if (key === CLOSED) return;
    setPersonasLoading(true);
    setPersonasLoadError(null);
    setFlowsLoading(true);
    setFlowLoadError(null);
  });

  useEffect(() => {
    if (!open) return;
    personasService.list()
      .then((loaded) => {
        setPersonas(loaded);
        setParticipants((current) => withSourceNames(current, loaded, (participant) => participant.personaId));
      })
      .catch((loadError) => {
        setPersonas([]);
        setPersonasLoadError(
          loadError instanceof Error
            ? loadError.message
            : t('meetings.participants.personasLoadError'),
        );
      })
      .finally(() => setPersonasLoading(false));
  }, [open, t]);

  useEffect(() => {
    if (!open) return;
    flowService.loadFlows()
      .then((loaded) => {
        setFlows(loaded);
        setParticipants((current) => withSourceNames(current, loaded, (participant) => participant.flowId));
      })
      .catch((loadError) => {
        setFlows([]);
        setFlowLoadError(
          loadError instanceof Error
            ? loadError.message
            : t('meetings.participants.flowsLoadError'),
        );
      })
      .finally(() => setFlowsLoading(false));
  }, [open, t]);

  useResetOnChange(open ? initialInput ?? null : CLOSED, (key) => {
    if (key === CLOSED) return;
    const draft = draftFromInput(key);
    setStep(0);
    setTitle(draft.title);
    setOpeningPrompt(draft.openingPrompt);
    setOpeningMedia(draft.openingMedia);
    setParticipants(draft.participants);
    setParticipantSource(draft.participantSource);
    setPersonaSkills({});
    setModeratorMode(draft.moderatorMode);
    setModeratorParticipantId(draft.moderatorParticipantId);
    setMaxRounds(draft.maxRounds);
    setConcurrencyLimit(draft.concurrencyLimit);
    setFinishThreshold(draft.finishThreshold);
    setErrorStrategy(draft.errorStrategy);
  });


  const missingPersonaIds = open
    ? [...new Set(participants
      .map((participant) => participant.personaId)
      .filter((personaId): personaId is string => Boolean(personaId)))]
      .filter((personaId) => !personaSkills[personaId])
    : [];
  if (missingPersonaIds.length > 0) {
    setPersonaSkills((current) => {
      const next = { ...current };
      for (const personaId of missingPersonaIds) next[personaId] ??= { loading: true };
      return next;
    });
  }

  useEffect(() => {
    if (!open) return;
    const pendingPersonaIds = Object.entries(personaSkills)
      .filter(([, state]) => state.loading && !startedSkillLoads.current.has(state))
      .map(([personaId, state]) => {
        startedSkillLoads.current.add(state);
        return personaId;
      });
    for (const personaId of pendingPersonaIds) {
      personasService.getComposition(personaId)
        .then((composition) => {
          setPersonaSkills((current) => ({
            ...current,
            [personaId]: { loading: false, composition },
          }));
          setParticipants((current) => current.map((participant) => {
            if (
              participant.personaId !== personaId
              || !participant.behaviorSlotKey
              || participant.behaviorName
            ) return participant;
            const behaviorName = composition.behaviorCards.find(
              (behavior) => behavior.slotKey === participant.behaviorSlotKey,
            )?.name;
            return behaviorName ? { ...participant, behaviorName } : participant;
          }));
        })
        .catch((loadError) => setPersonaSkills((current) => ({
          ...current,
          [personaId]: {
            loading: false,
            error: loadError instanceof Error
              ? loadError.message
              : t('meetings.participants.behaviorLoadError'),
          },
        })));
    }
  }, [open, personaSkills, t]);

  // Participant selection happens before facilitation, so arrive on that
  // step with a useful parallel default instead of inheriting the temporary
  // one-agent clamp from the first card selected.
  const suggestConcurrency = () => setConcurrencyLimit(suggestedConcurrency(initialInput, participants.length));
  useResetOnChange(participants, suggestConcurrency);
  useResetOnChange(initialInput?.policy?.concurrencyLimit, suggestConcurrency);

  if (moderatorParticipantId && !participants.some((person) => person.id === moderatorParticipantId)) {
    setModeratorParticipantId('');
  }

  const duplicateAliases = useMemo(() => {
    const counts = new Map<string, number>();
    for (const participant of participants) {
      const key = participant.name.trim().toLocaleLowerCase();
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return new Set([...counts].filter(([, count]) => count > 1).map(([name]) => name));
  }, [participants]);

  const personaParticipantsReady = participants.every((participant) => {
    if (!participant.personaId) return true;
    const composition = personaSkills[participant.personaId]?.composition;
    if (!composition) return false;
    if (!participant.behaviorSlotKey) return composition.core?.readiness.state === 'ready';
    return composition.behaviorCards.some((behavior) => (
      behavior.slotKey === participant.behaviorSlotKey
      && behavior.readiness.state === 'ready'
    ));
  });

  const stepValid = [
    title.trim().length >= 3 && openingPrompt.trim().length >= 10,
    participants.length >= 2
      && participants.every((person) => person.name.trim().length > 0)
      && duplicateAliases.size === 0
      && personaParticipantsReady,
    moderatorMode === 'none' || Boolean(moderatorParticipantId),
    true,
  ][step];

  const reset = () => {
    setStep(0);
    setTitle('');
    setOpeningPrompt('');
    setOpeningMedia([]);
    setParticipants([]);
    setParticipantSource('persona');
    setPersonaSkills({});
    setModeratorMode('none');
    setModeratorParticipantId('');
    setMaxRounds(6);
    setConcurrencyLimit(4);
    setFinishThreshold('majority');
    setErrorStrategy('collect-all');
  };

  const handleClose = () => {
    if (submitting) return;
    reset();
    onClose();
  };

  const toggleFlow = (flow: Flow) => {
    setParticipants((current) => {
      const existing = current.find((person) => person.flowId === flow.id);
      if (existing) return current.filter((person) => person.id !== existing.id);
      return [...current, {
        id: makeId(),
        flowId: flow.id,
        sourceName: flow.name,
        name: flow.name,
      }];
    });
  };

  const togglePersona = (persona: Persona) => {
    setParticipants((current) => {
      const existing = current.find((person) => person.personaId === persona.id);
      if (existing) return current.filter((person) => person.id !== existing.id);
      return [...current, {
        id: makeId(),
        personaId: persona.id,
        sourceName: persona.name,
        name: persona.name,
      }];
    });
  };

  const togglePick = (pick: RemotePick) => {
    setParticipants((current) => {
      const existing = current.find((person) => pickKeyOf(person) === pick.key);
      if (existing) return current.filter((person) => person.id !== existing.id);
      const { fleet, ...target } = pick.input;
      return [...current, {
        id: makeId(),
        ...target,
        ...(fleet ? { fleet: { ...fleet, machineName: pick.machineName } } : {}),
        sourceName: pick.name,
        name: pick.name,
      }];
    });
  };
  const pickedKeys = new Set(participants.flatMap((participant) => pickKeyOf(participant) ?? []));

  const submit = () => {
    const input: CreateMeetingInput = {
      title: title.trim(),
      openingPrompt: openingPrompt.trim(),
      openingMedia: openingMedia.length ? openingMedia : undefined,
      participants: participants.map((participant) => ({
        id: participant.id,
        flowId: participant.flowId,
        personaId: participant.personaId,
        ...pickRequest(participant),
        behaviorSlotKey: participant.behaviorSlotKey,
        behaviorName: participant.behaviorSlotKey ? participant.behaviorName : undefined,
        name: participant.name.trim(),
        role: moderatorMode !== 'none' && participant.id === moderatorParticipantId
          ? 'moderator'
          : 'participant',
      })),
      moderatorParticipantId: moderatorMode === 'none' ? undefined : moderatorParticipantId,
      policy: {
        maxRounds: Math.max(1, maxRounds),
        concurrencyLimit,
        moderatorMode,
        finishThreshold,
        errorStrategy,
        allSilentBehavior: 'finish',
      },
      parentMeetingId: initialInput?.parentMeetingId,
    };
    void onSubmit(input);
  };

  const attachFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    const read = (file: File) => new Promise<ModelMediaPart>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error ?? new Error(`Could not read ${file.name}`));
      reader.onload = () => {
        const result = String(reader.result ?? '');
        resolve({
          type: file.type.startsWith('image/') ? 'image' : file.type.startsWith('audio/') ? 'audio' : file.type.startsWith('video/') ? 'video' : 'file',
          mimeType: file.type || 'application/octet-stream',
          data: result.includes(',') ? result.slice(result.indexOf(',') + 1) : result,
          name: file.name,
        });
      };
      reader.readAsDataURL(file);
    });
    const next = await Promise.all(Array.from(files).map(read));
    setOpeningMedia((current) => [...current, ...next].slice(0, 8));
  };

  const steps = [
    t('meetings.wizard.step.topic'),
    t('meetings.wizard.step.participants'),
    t('meetings.wizard.step.facilitation'),
    t('meetings.wizard.step.review'),
  ];

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      fullScreen={fullScreen}
      fullWidth
      maxWidth="md"
      slotProps={{ paper: {
        sx: {
          minHeight: { sm: 680 },
          overflow: 'hidden',
          border: { sm: `1px solid ${alpha(theme.palette.primary.main, 0.2)}` },
          backgroundImage: `linear-gradient(145deg, ${alpha(theme.palette.primary.main, 0.045)}, transparent 34%)`,
        },
      } }}
    >
      <DialogHeaderActions
        onClose={handleClose}
        showAskFlujo={false}
        showBugReport={false}
        title={<Stack direction="row" sx={{ alignItems: "center" }} spacing={1.4}><Avatar sx={{ width: 42, height: 42, bgcolor: alpha(theme.palette.primary.main, 0.14), color: 'primary.light' }}><GroupsRounded /></Avatar><Box><Typography variant="overline" color="primary.light" sx={{ letterSpacing: '0.12em' }}>{initialInput?.parentMeetingId ? t('meetings.followup') : t('meetings.experimental')}</Typography><Typography variant="h6" component="div" sx={{ fontWeight: 750 }}>{t('meetings.wizard.title')}</Typography></Box></Stack>}
      />

      <Box sx={{ px: { xs: 2, sm: 3 }, pb: 2 }}>
        <Stepper
          activeStep={step}
          alternativeLabel={!fullScreen}
          orientation={fullScreen ? 'horizontal' : 'horizontal'}
          sx={{
            '& .MuiStepLabel-label': { fontSize: { xs: '0.7rem', sm: '0.82rem' } },
            '& .MuiStepIcon-root.Mui-active': { filter: `drop-shadow(0 0 8px ${alpha(theme.palette.primary.main, 0.5)})` },
          }}
        >
          {steps.map((label) => (
            <Step key={label}><StepLabel>{label}</StepLabel></Step>
          ))}
        </Stepper>
      </Box>
      <Divider />

      <DialogContent sx={{ px: { xs: 2, sm: 4 }, py: 3 }}>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

        {step === 0 && (
          <Stack spacing={2.6} sx={{ maxWidth: 680, mx: 'auto' }}>
            <Paper variant="outlined" sx={{ p: 2.25, background: `linear-gradient(135deg, ${alpha(theme.palette.primary.main, 0.1)}, ${alpha(theme.palette.secondary.main, 0.04)})` }}>
              <Stack direction="row" spacing={1.5} sx={{ alignItems: "flex-start" }}>
                <Avatar sx={{ bgcolor: 'primary.main' }}><AutoAwesomeRounded /></Avatar>
                <Box>
              <Typography variant="h5" sx={{ fontWeight: 760, letterSpacing: '-0.025em' }}>
                {t('meetings.topic.title')}
              </Typography>
              <Typography color="text.secondary" sx={{ mt: 0.6 }}>
                {t('meetings.topic.description')}
              </Typography>
                </Box>
              </Stack>
            </Paper>
            <TextField
              autoFocus
              fullWidth
              label={t('meetings.topic.name')}
              placeholder={t('meetings.topic.namePlaceholder')}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              helperText={title.length > 0 && title.trim().length < 3 ? t('meetings.topic.nameHelp') : ' '}
            />
            <TextField
              fullWidth
              multiline
              minRows={7}
              label={t('meetings.topic.prompt')}
              placeholder={t('meetings.topic.promptPlaceholder')}
              value={openingPrompt}
              onChange={(event) => setOpeningPrompt(event.target.value)}
              helperText={t('meetings.topic.promptHelp')}
            />
            <Box>
              <Button component="label" variant="outlined" startIcon={<AttachFileRounded />}>
                {t('meetings.attachments.add')}
                <Box component="input" type="file" multiple hidden onChange={(event) => { void attachFiles(event.currentTarget.files); event.currentTarget.value = ''; }} />
              </Button>
              <Typography variant="caption" color="text.secondary" sx={{ ml: 1 }}>{t('meetings.attachments.help')}</Typography>
              {openingMedia.length > 0 && (
                <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: "wrap",  mt: 1 }}>
                  {openingMedia.map((part, index) => (
                    <Chip key={`${part.name}-${index}`} icon={<DescriptionRounded />} label={part.name ?? t('meetings.attachments.file')} onDelete={() => setOpeningMedia((current) => current.filter((_, itemIndex) => itemIndex !== index))} />
                  ))}
                </Stack>
              )}
            </Box>
            <Paper
              variant="outlined"
              sx={{ p: 2, display: 'flex', gap: 1.5, bgcolor: alpha(theme.palette.info.main, 0.045) }}
            >
              <AutoAwesomeRounded color="info" sx={{ mt: 0.2 }} />
              <Box>
                <Typography variant="subtitle2">{t('meetings.topic.tipTitle')}</Typography>
                <Typography variant="body2" color="text.secondary">{t('meetings.topic.tip')}</Typography>
              </Box>
            </Paper>
          </Stack>
        )}

        {step === 1 && (
          <Stack spacing={2.4}>
            <Box>
              <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
                <Typography variant="h5" sx={{ fontWeight: 760, letterSpacing: '-0.025em' }}>
                  {t('meetings.participants.title')}
                </Typography>
                <Chip
                  size="small"
                  color={participants.length >= 2 ? 'success' : 'default'}
                  label={t('meetings.participants.selected', { count: participants.length })}
                />
              </Stack>
              <Typography color="text.secondary" sx={{ mt: 0.6 }}>
                {t('meetings.participants.description')}
              </Typography>
            </Box>

            <Paper variant="outlined" sx={{ p: 1.5 }}>
              <FormControl>
                <FormLabel>{t('meetings.participants.source.label')}</FormLabel>
                <RadioGroup
                  row
                  value={participantSource}
                  onChange={(event) => setParticipantSource(event.target.value as ParticipantSource)}
                >
                  <FormControlLabel
                    value="persona"
                    control={<Radio />}
                    label={(
                      <Box sx={{ py: 0.5 }}>
                        <Stack direction="row" spacing={0.75} sx={{ alignItems: "center" }}>
                          <Typography sx={{ fontWeight: 700 }}>{t('meetings.participants.source.persona')}</Typography>
                          <Chip size="small" color="primary" label={t('meetings.participants.source.recommended')} />
                        </Stack>
                        <Typography variant="caption" color="text.secondary">
                          {t('meetings.participants.source.personaHelp')}
                        </Typography>
                      </Box>
                    )}
                  />
                  <FormControlLabel
                    value="flow"
                    control={<Radio />}
                    label={(
                      <Box sx={{ py: 0.5 }}>
                        <Typography sx={{ fontWeight: 700 }}>{t('meetings.participants.source.flow')}</Typography>
                        <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
                          {t('meetings.participants.source.flowHelp')}
                        </Typography>
                      </Box>
                    )}
                  />
                  <FormControlLabel
                    value="model"
                    control={<Radio />}
                    label={(
                      <Box sx={{ py: 0.5 }}>
                        <Typography sx={{ fontWeight: 700 }}>{t('meetings.wizard.sourceModel')}</Typography>
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{t('meetings.wizard.sourceModelHelp')}</Typography>
                      </Box>
                    )}
                  />
                  <FormControlLabel
                    value="remote"
                    control={<Radio />}
                    label={(
                      <Box sx={{ py: 0.5 }}>
                        <Typography sx={{ fontWeight: 700 }}>{t('meetings.wizard.sourceRemote')}</Typography>
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{t('meetings.wizard.sourceRemoteHelp')}</Typography>
                      </Box>
                    )}
                  />
                </RadioGroup>
              </FormControl>
            </Paper>

            {participantSource === 'remote' ? (
              <RemoteAndA2APicker purpose="guests" pickedKeys={pickedKeys} onPickA2A={togglePick} onPickFleet={togglePick} />
            ) : participantSource === 'model' ? (
              models.failed ? (
                <Alert severity="error" action={<Button color="inherit" size="small" onClick={models.retry}>{t('common.tryAgain')}</Button>}>{t('chat.target.modelsLoadFailed')}</Alert>
              ) : !models.loading && models.selectable.length === 0 ? (
                <Alert severity="info" action={<Button href="/models?add=1">{t('models.connectAi')}</Button>}>{t('chat.quick.noModels')}</Alert>
              ) : (
                <Box sx={{ maxHeight: 520, overflowY: 'auto', pr: 0.5 }}>
                  <CardPickerGrid
                    isLoading={models.loading}
                    loadingMessage={t('chat.target.loadingModels')}
                    searchable
                    stickySearch
                    columns={{ xs: 12, sm: 12, md: 6 }}
                    searchPlaceholder={t('models.searchPlaceholder')}
                    items={models.selectable.map((model) => {
                      const pick = savedModelPick(model);
                      const selected = pickedKeys.has(modelPickKey(model.id));
                      return {
                        key: model.id,
                        searchText: `${pick.name} ${model.name}`,
                        content: <ModelCard model={model} selectable selected={selected} selectionMode="multiple" onSelect={() => togglePick(pick)} />,
                      };
                    })}
                  />
                </Box>
              )
            ) : participantSource === 'persona' ? (
              personasLoading ? (
                <Stack spacing={1.5} sx={{ alignItems: "center",  py: 8 }}>
                  <CircularProgress size={30} />
                  <Typography color="text.secondary">{t('meetings.participants.personasLoading')}</Typography>
                </Stack>
              ) : personasLoadError ? (
                <Alert severity="error">{personasLoadError}</Alert>
              ) : personas.length === 0 ? (
                <Alert severity="info" action={<Button href="/personas">{t('meetings.participants.createPersona')}</Button>}>
                  {t('meetings.participants.personasEmpty')}
                </Alert>
              ) : (
                <Box sx={{ maxHeight: 520, overflowY: 'auto', pr: 0.5 }}>
                  <CardPickerGrid
                    searchable
                    stickySearch
                    selectionMode="multiple"
                    ariaLabel={t('meetings.participants.personas')}
                    columns={{ xs: 12, sm: 12, md: 6 }}
                    searchPlaceholder={t('meetings.participants.searchPersonas')}
                    items={personas.map((persona) => {
                      const selected = participants.some((person) => person.personaId === persona.id);
                      const unavailable = persona.provisioningState !== 'ready'
                        || persona.lifecycleState === 'disabled';
                      return {
                        key: persona.id,
                        label: persona.name,
                        selected,
                        disabled: unavailable && !selected,
                        searchText: `${persona.name} ${persona.mission ?? ''}`,
                        onSelect: () => togglePersona(persona),
                        content: (
                          <Card
                            variant="outlined"
                            sx={{
                              height: '100%',
                              p: 2,
                              borderColor: selected ? 'primary.main' : 'divider',
                              bgcolor: selected ? alpha(theme.palette.primary.main, 0.07) : undefined,
                            }}
                          >
                            <Stack direction="row" spacing={1.5} sx={{ alignItems: "flex-start" }}>
                              <Avatar src={persona.presentation?.avatarUrl} alt={persona.name}>
                                {persona.name.slice(0, 2).toUpperCase()}
                              </Avatar>
                              <Box sx={{ flex: 1, minWidth: 0 }}>
                                <Stack direction="row" spacing={0.75} sx={{ alignItems: "center", flexWrap: "wrap" }} useFlexGap>
                                  <Typography sx={{ fontWeight: 750 }}>{persona.name}</Typography>
                                  <Chip size="small" label={t('meetings.participants.persona')} />
                                  {unavailable && (
                                    <Chip size="small" color="warning" label={t('meetings.participants.personaUnavailable')} />
                                  )}
                                </Stack>
                                {persona.mission && (
                                  <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                                    {persona.mission}
                                  </Typography>
                                )}
                              </Box>
                            </Stack>
                          </Card>
                        ),
                      };
                    })}
                  />
                </Box>
              )
            ) : flowsLoading ? (
              <Stack spacing={1.5} sx={{ alignItems: "center",  py: 8 }}>
                <CircularProgress size={30} />
                <Typography color="text.secondary">{t('meetings.participants.flowsLoading')}</Typography>
              </Stack>
            ) : flowLoadError ? (
              <Alert severity="error">{flowLoadError}</Alert>
            ) : flows.length === 0 ? (
              <Alert severity="info" action={<Button href="/flows">{t('meetings.participants.createFlow')}</Button>}>
                {t('meetings.participants.flowsEmpty')}
              </Alert>
            ) : (
              <Box sx={{ maxHeight: 520, overflowY: 'auto', pr: 0.5 }}>
                <CardPickerGrid
                  searchable
                  stickySearch
                  selectionMode="multiple"
                  ariaLabel={t('meetings.participants.flows')}
                  columns={{ xs: 12, sm: 12, md: 6 }}
                  searchPlaceholder={t('meetings.participants.searchFlows')}
                  items={flows.map((flow) => {
                    const selected = participants.some((person) => person.flowId === flow.id);
                    return {
                      key: flow.id,
                      label: flowNames.get(flow.id)!,
                      selected,
                      searchText: `${flow.name} ${flow.description ?? ''}`,
                      onSelect: () => toggleFlow(flow),
                      content: (
                        <FlowCard
                          flow={flow}
                          selected={selected}
                          pickerMode
                          selectionManaged
                          onSelect={() => {}}
                        />
                      ),
                    };
                  })}
                />
              </Box>
            )}

            {participants.length > 0 && (
              <Box>
                <Typography variant="subtitle2" sx={{ mb: 1 }}>{t('meetings.participants.aliases')}</Typography>
                <Stack spacing={1}>
                  {participants.map((participant, index) => {
                    const duplicate = duplicateAliases.has(participant.name.trim().toLocaleLowerCase());
                    const skills = participant.personaId
                      ? personaSkills[participant.personaId]
                      : undefined;
                    const selectedBehavior = participant.behaviorSlotKey
                      ? skills?.composition?.behaviorCards.find(
                        (behavior) => behavior.slotKey === participant.behaviorSlotKey,
                      )
                      : undefined;
                    return (
                      <Paper key={participant.id} variant="outlined" sx={{ p: 1.25 }}>
                        <Stack direction="row" spacing={1.2} sx={{ alignItems: "flex-start" }}>
                          <Avatar sx={{ width: 34, height: 34, fontSize: '0.85rem', bgcolor: 'primary.dark' }}>
                            {index + 1}
                          </Avatar>
                          <Stack spacing={1.1} sx={{ flex: 1, minWidth: 0 }}>
                            <TextField
                              size="small"
                              fullWidth
                              label={t('meetings.participants.alias')}
                              value={participant.name}
                              error={duplicate || !participant.name.trim()}
                              helperText={duplicate
                                ? t('meetings.participants.aliasDuplicate')
                                : `${participant.sourceName} · ${meetingParticipantSourceLabel(participant, t)}`}
                              onChange={(event) => setParticipants((current) => current.map((person) => (
                                person.id === participant.id ? { ...person, name: event.target.value } : person
                              )))}
                            />
                            {participant.personaId && skills?.loading && (
                              <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
                                <CircularProgress size={16} />
                                <Typography variant="body2" color="text.secondary">
                                  {t('meetings.participants.behaviorLoading')}
                                </Typography>
                              </Stack>
                            )}
                            {participant.personaId && skills?.error && (
                              <Alert severity="error">{skills.error}</Alert>
                            )}
                            {participant.personaId && skills?.composition && (
                              <FormControl fullWidth size="small">
                                <InputLabel id={`meeting-persona-behavior-${participant.id}`}>
                                  {t('meetings.participants.behavior', { name: participant.name })}
                                </InputLabel>
                                <Select
                                  labelId={`meeting-persona-behavior-${participant.id}`}
                                  label={t('meetings.participants.behavior', { name: participant.name })}
                                  value={participant.behaviorSlotKey ?? ''}
                                  onChange={(event) => {
                                    const behaviorSlotKey = event.target.value || undefined;
                                    const behaviorName = behaviorSlotKey
                                      ? skills.composition?.behaviorCards.find(
                                        (behavior) => behavior.slotKey === behaviorSlotKey,
                                      )?.name
                                      : undefined;
                                    setParticipants((current) => current.map((person) => (
                                      person.id === participant.id
                                        ? { ...person, behaviorSlotKey, behaviorName }
                                        : person
                                    )));
                                  }}
                                >
                                  <MenuItem
                                    value=""
                                    disabled={skills.composition.core?.readiness.state !== 'ready'}
                                  >
                                    {t('meetings.participants.mainRole')}
                                  </MenuItem>
                                  {skills.composition.behaviorCards.map((behavior) => (
                                    <MenuItem
                                      key={behavior.ref}
                                      value={behavior.slotKey}
                                      disabled={behavior.readiness.state !== 'ready'}
                                    >
                                      {behavior.name}
                                    </MenuItem>
                                  ))}
                                  {participant.behaviorSlotKey
                                    && !skills.composition.behaviorCards.some(
                                      (behavior) => behavior.slotKey === participant.behaviorSlotKey,
                                    ) && (
                                      <MenuItem value={participant.behaviorSlotKey} disabled>
                                        {t('meetings.participants.behaviorUnavailable')}
                                      </MenuItem>
                                    )}
                                </Select>
                                <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5 }}>
                                  {selectedBehavior?.description ?? t('meetings.participants.behaviorHelp')}
                                </Typography>
                              </FormControl>
                            )}
                          </Stack>
                          <Tooltip title={t('meetings.participants.remove')}>
                            <IconButton aria-label={t('meetings.participants.removeNamed', { name: participant.name })} onClick={() => setParticipants((current) => current.filter((person) => person.id !== participant.id))}>
                              <CloseRounded />
                            </IconButton>
                          </Tooltip>
                        </Stack>
                      </Paper>
                    );
                  })}
                </Stack>
              </Box>
            )}

            {participants.length < 2 && (
              <Alert severity="warning">{t('meetings.participants.minimum')}</Alert>
            )}
          </Stack>
        )}

        {step === 2 && (
          <Stack spacing={3} sx={{ maxWidth: 760, mx: 'auto' }}>
            <Box>
              <Typography variant="h5" sx={{ fontWeight: 760, letterSpacing: '-0.025em' }}>
                {t('meetings.facilitation.title')}
              </Typography>
              <Typography color="text.secondary" sx={{ mt: 0.6 }}>
                {t('meetings.facilitation.description')}
              </Typography>
            </Box>

            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(3, 1fr)' }, gap: 1.25 }}>
              {(['none', 'bookends', 'facilitated'] as const).map((mode) => {
                const selected = moderatorMode === mode;
                const Icon = modeIcons[mode];
                return (
                  <Card
                    key={mode}
                    variant="outlined"
                    sx={{ borderColor: selected ? 'primary.main' : 'divider', bgcolor: selected ? alpha(theme.palette.primary.main, 0.07) : undefined }}
                  >
                    <CardActionArea
                      onClick={() => {
                        setModeratorMode(mode);
                        if (mode === 'none') setModeratorParticipantId('');
                      }}
                      sx={{ height: '100%', p: 2 }}
                    >
                      <Stack spacing={1}>
                        <Icon color={selected ? 'primary' : 'action'} />
                        <Typography sx={{ fontWeight: 720 }}>{t(`meetings.facilitation.mode.${mode}`)}</Typography>
                        <Typography variant="body2" color="text.secondary">
                          {t(`meetings.facilitation.mode.${mode}Help`)}
                        </Typography>
                      </Stack>
                    </CardActionArea>
                  </Card>
                );
              })}
            </Box>

            {moderatorMode !== 'none' && (
              <FormControl fullWidth>
                <FormLabel sx={{ mb: 1 }}>{t('meetings.facilitation.moderator')}</FormLabel>
                <Select
                  value={moderatorParticipantId}
                  displayEmpty
                  onChange={(event) => setModeratorParticipantId(event.target.value)}
                >
                  <MenuItem value="" disabled>{t('meetings.facilitation.chooseModerator')}</MenuItem>
                  {participants.map((participant) => (
                    <MenuItem key={participant.id} value={participant.id}>{participant.name}</MenuItem>
                  ))}
                </Select>
              </FormControl>
            )}

            <Paper variant="outlined" sx={{ p: { xs: 2, sm: 2.5 } }}>
              <Stack spacing={3}>
                <Stack direction="row" spacing={2} sx={{ justifyContent: "space-between", alignItems: "center" }}>
                  <Box>
                    <Typography sx={{ fontWeight: 700 }}>{t('meetings.facilitation.rounds')}</Typography>
                    <Typography variant="body2" color="text.secondary">{t('meetings.facilitation.roundsHelp')}</Typography>
                  </Box>
                  <TextField
                    type="number"
                    size="small"
                    value={maxRounds || ''}
                    onChange={(event) => setMaxRounds(Math.floor(Number(event.target.value)))}
                    onBlur={() => setMaxRounds((rounds) => Math.max(1, rounds))}
                    slotProps={{ htmlInput: { min: 1, 'aria-label': t('meetings.facilitation.rounds') } }}
                    sx={{ width: 104, flexShrink: 0 }}
                  />
                </Stack>
                <Divider />
                <Box>
                  <Stack direction="row" sx={{ justifyContent: "space-between", alignItems: "center" }}>
                    <Box>
                      <Typography sx={{ fontWeight: 700 }}>{t('meetings.facilitation.concurrency')}</Typography>
                      <Typography variant="body2" color="text.secondary">{t('meetings.facilitation.concurrencyHelp')}</Typography>
                    </Box>
                    <Chip label={concurrencyLimit} variant="outlined" />
                  </Stack>
                  <Slider
                    value={concurrencyLimit}
                    min={1}
                    max={Math.max(1, participants.length)}
                    step={1}
                    onChange={(_, value) => setConcurrencyLimit(value as number)}
                  />
                </Box>
              </Stack>
            </Paper>

            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 2 }}>
              <FormControl>
                <FormLabel><Stack direction="row" spacing={0.7} sx={{ alignItems: "center" }}><HowToVoteRounded fontSize="small" /><span>{t('meetings.facilitation.finishRule')}</span></Stack></FormLabel>
                <RadioGroup value={finishThreshold} onChange={(event) => setFinishThreshold(event.target.value as MeetingPolicy['finishThreshold'])}>
                  <FormControlLabel value="majority" control={<Radio />} label={t('meetings.facilitation.majority')} />
                  <FormControlLabel value="unanimous" control={<Radio />} label={t('meetings.facilitation.unanimous')} />
                </RadioGroup>
              </FormControl>
              <FormControl>
                <FormLabel><Stack direction="row" spacing={0.7} sx={{ alignItems: "center" }}><ShieldRounded fontSize="small" /><span>{t('meetings.facilitation.errors')}</span></Stack></FormLabel>
                <RadioGroup value={errorStrategy} onChange={(event) => setErrorStrategy(event.target.value as MeetingPolicy['errorStrategy'])}>
                  <FormControlLabel value="collect-all" control={<Radio />} label={t('meetings.facilitation.keepGoing')} />
                  <FormControlLabel value="fail-fast" control={<Radio />} label={t('meetings.facilitation.stopOnError')} />
                </RadioGroup>
              </FormControl>
            </Box>
          </Stack>
        )}

        {step === 3 && (
          <Stack spacing={2.5} sx={{ maxWidth: 760, mx: 'auto' }}>
            <Box>
              <Typography variant="h5" sx={{ fontWeight: 760, letterSpacing: '-0.025em' }}>
                {t('meetings.review.title')}
              </Typography>
              <Typography color="text.secondary" sx={{ mt: 0.6 }}>{t('meetings.review.description')}</Typography>
            </Box>
            <Paper variant="outlined" sx={{ p: { xs: 2, sm: 2.5 } }}>
              <Typography variant="overline" color="primary.light">{t('meetings.review.topic')}</Typography>
              <Typography variant="h6" sx={{ fontWeight: 740 }}>{title}</Typography>
              <Typography sx={{ mt: 1, whiteSpace: 'pre-wrap' }} color="text.secondary">{openingPrompt}</Typography>
              {openingMedia.length > 0 && <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: "wrap",  mt: 1.5 }}>{openingMedia.map((part, index) => <Chip key={`${part.name}-${index}`} size="small" icon={<DescriptionRounded />} label={part.name ?? t('meetings.attachments.file')} />)}</Stack>}
            </Paper>
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 2 }}>
              <Paper variant="outlined" sx={{ p: 2 }}>
                <Typography variant="overline" color="text.secondary">{t('meetings.review.team')}</Typography>
                <Stack spacing={1} sx={{ mt: 0.5 }}>
                  {participants.map((participant) => (
                    <Stack key={participant.id} direction="row" spacing={1} sx={{ alignItems: "center" }}>
                      <Avatar sx={{ width: 30, height: 30, fontSize: '0.75rem' }}>{participant.name.slice(0, 2).toUpperCase()}</Avatar>
                      <Box sx={{ minWidth: 0 }}>
                        <Typography variant="body2" sx={{ fontWeight: 700 }} noWrap>{participant.name}</Typography>
                        <Typography variant="caption" color="text.secondary" noWrap>
                          {participant.sourceName} · {meetingParticipantSourceLabel(participant, t)}
                        </Typography>
                      </Box>
                      {participant.id === moderatorParticipantId && <Chip size="small" label={t('meetings.moderator')} color="secondary" />}
                    </Stack>
                  ))}
                </Stack>
              </Paper>
              <Paper variant="outlined" sx={{ p: 2 }}>
                <Typography variant="overline" color="text.secondary">{t('meetings.review.format')}</Typography>
                <Stack spacing={1.2} sx={{ mt: 0.7 }}>
                  <Typography variant="body2"><strong>{t('meetings.review.facilitator')}:</strong> {t(`meetings.facilitation.mode.${moderatorMode}`)}</Typography>
                  <Typography variant="body2"><strong>{t('meetings.review.limit')}:</strong> {t('meetings.facilitation.roundCount', { count: maxRounds })}</Typography>
                  <Typography variant="body2"><strong>{t('meetings.review.parallel')}:</strong> {concurrencyLimit}</Typography>
                  <Typography variant="body2"><strong>{t('meetings.review.consensus')}:</strong> {t(`meetings.facilitation.${finishThreshold}`)}</Typography>
                </Stack>
              </Paper>
            </Box>
            <Alert severity="info" icon={<AutoAwesomeRounded />}>
              {t('meetings.review.startHelp')}
            </Alert>
            <Alert severity="warning" icon={<ShieldRounded />}>
              {t('meetings.review.unattendedTools')}
            </Alert>
          </Stack>
        )}
      </DialogContent>

      <Divider />
      <DialogActions sx={{ px: { xs: 2, sm: 3 }, py: 2, justifyContent: 'space-between' }}>
        <Button onClick={step === 0 ? handleClose : () => setStep((current) => current - 1)} disabled={submitting}>
          {step === 0 ? t('common.cancel') : t('common.back')}
        </Button>
        {step < 3 ? (
          <Button variant="contained" onClick={() => setStep((current) => current + 1)} disabled={!stepValid}>
            {t('common.next')}
          </Button>
        ) : (
          <Button
            variant="contained"
            size="large"
            startIcon={submitting ? <CircularProgress size={18} color="inherit" /> : <GroupsRounded />}
            onClick={submit}
            disabled={submitting}
          >
            {submitting ? t('meetings.review.starting') : t('meetings.review.start')}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
