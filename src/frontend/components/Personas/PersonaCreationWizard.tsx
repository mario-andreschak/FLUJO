"use client";

import {
  AddRounded,
} from '@mui/icons-material';
import {
  Alert,
  Avatar,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  LinearProgress,
  Stack,
  Step,
  StepLabel,
  Stepper,
  TextField,
  Typography,
  useMediaQuery,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import Link from 'next/link';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';

import { distinctFlowNames } from '@/utils/shared/distinctNames';
import FlowCard from '@/frontend/components/Flow/FlowDashboard/FlowCard';
import ServerCard from '@/frontend/components/mcp/MCPServerManager/ServerCard';
import { useMcpAppsDiscovery } from '@/frontend/components/mcp/useMcpAppsDiscovery';
import CardPickerGrid from '@/frontend/components/shared/CardPickerGrid';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { flowService } from '@/frontend/services/flow';
import {
  PersonasApiError,
  personasService,
  type PersonaBundle,
  type RolesResponse,
} from '@/frontend/services/personas';
import type { Flow } from '@/frontend/types/flow/flow';
import { personaFlowBuilderUrl } from '@/frontend/utils/personaFlowNavigation';
import { localizeRoleBehavior } from '@/frontend/utils/roleBehaviorLabels';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type {
  PersonaCreationDraft,
  PersonaCreationDraftPayload,
  PersonaCreationReadiness,
  PersonaFlowReadiness,
} from '@/shared/types/enduringAgent';
import { LINK_MAX_LENGTH, LONG_TEXT_MAX_LENGTH, NAME_MAX_LENGTH } from '@/shared/types/enduringAgent';

import RoleVersionCard from './RoleVersionCard';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';

interface PersonaCreationWizardProps {
  open: boolean;
  draft?: PersonaCreationDraft | null;
  onClose: () => void;
  onCreated: (detail: PersonaBundle) => void;
  onDraftSaved: (draft: PersonaCreationDraft) => void;
  onDraftDiscarded: (draftId: string) => void;
}

const EMPTY_READINESS: PersonaFlowReadiness = { state: 'missing', issues: [] };

function rolePickerVersions(
  response: RolesResponse | null,
  selectedRoleVersionId = '',
): RolesResponse['roleVersions'] {
  if (!response) return [];
  const currentVersionByDefinition = new Map(
    response.roleDefinitions.map((definition) => [definition.id, definition.currentVersionId]),
  );
  const versionsByDefinition = new Map<string, RolesResponse['roleVersions']>();
  for (const version of response.roleVersions) {
    const versions = versionsByDefinition.get(version.roleDefinitionId) ?? [];
    versions.push(version);
    versionsByDefinition.set(version.roleDefinitionId, versions);
  }
  return [...versionsByDefinition.values()].flatMap((versions) => {
    const selected = versions.find((version) => version.id === selectedRoleVersionId);
    if (selected) return [selected];
    const currentId = currentVersionByDefinition.get(versions[0].roleDefinitionId);
    const current = versions.find((version) => version.id === currentId);
    if (current) return [current];
    return [[...versions].sort(
      (left, right) => right.version - left.version || right.createdAt - left.createdAt,
    )[0]];
  });
}

function suggestedMcpServerRefs(
  role: RolesResponse['roleVersions'][number] | undefined,
): string[] {
  if (!role) return [];
  const refs = role.suggestedApps !== undefined
    ? role.suggestedApps.map((app) => app.mcpServerName)
    : role.capabilityRequirements?.preferredMcpServers ?? [];
  return Array.from(new Set(refs));
}

function validOptionalUrl(value: string): boolean {
  if (!value.trim()) return true;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export default function PersonaCreationWizard({
  open,
  draft,
  onClose,
  onCreated,
  onDraftSaved,
  onDraftDiscarded,
}: PersonaCreationWizardProps) {
  const { t, formatNumber } = useI18n();
  const nearLimit = (text: string, max: number) =>
    text.length >= max * 0.9 ? `${formatNumber(text.length)} / ${formatNumber(max)}` : undefined;
  const tRef = useRef(t);
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const [step, setStep] = useState(0);
  const dialogId = useId();
  const stepHeadingRef = useRef<HTMLHeadingElement>(null);
  const previousStepRef = useRef(step);
  useEffect(() => {
    const changed = previousStepRef.current !== step;
    previousStepRef.current = step;
    if (open && changed) stepHeadingRef.current?.focus();
  }, [open, step]);
  const [roles, setRoles] = useState<RolesResponse | null>(null);
  const [flows, setFlows] = useState<Flow[]>([]);
  const [name, setName] = useState('');
  const [mission, setMission] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const [roleVersionId, setRoleVersionId] = useState('');
  const [coreFlowRef, setCoreFlowRef] = useState('');
  const [behaviorFlowRefs, setBehaviorFlowRefs] = useState<string[]>([]);
  const [pickedAppRefs, setPickedAppRefs] = useState<string[]>([]);
  const [appsEdited, setAppsEdited] = useState(false);
  const [memories, setMemories] = useState(['']);
  const [idempotencyKey, setIdempotencyKey] = useState(() => uuidv4());
  const [readiness, setReadiness] = useState<Record<string, PersonaFlowReadiness>>({});
  const [loadingReadiness, setLoadingReadiness] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [loading, setLoading] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<
    'personas.create.draftResumed' | 'personas.create.savingDraft' | 'personas.create.draftSaved' | null
  >(null);
  const [draftRecord, setDraftRecord] = useState<PersonaCreationDraft | null>(null);
  const [roleRefreshError, setRoleRefreshError] = useState<string | null>(null);
  const [setupCheck, setSetupCheck] = useState<{ key: string; result: PersonaCreationReadiness } | null>(null);
  const [setupRefresh, setSetupRefresh] = useState(0);
  const roleRequestRef = useRef<{ sequence: number; controller: AbortController | null }>({
    sequence: 0,
    controller: null,
  });
  const lastRoleRefreshAtRef = useRef(0);
  const resumedDraftRef = useRef<{ id: string; workspaceId: string } | null>(null);

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  const {
    servers: appServers,
    loading: appsLoading,
    refreshing: appsRefreshing,
    error: appsError,
    refresh: refreshApps,
  } = useMcpAppsDiscovery({ active: open, includeAllServers: true });

  const steps = useMemo(() => [
    t('personas.create.step.identity'),
    t('personas.create.step.role'),
    t('personas.create.step.apps'),
    t('personas.create.step.behaviors'),
    t('personas.create.step.review'),
  ], [t]);

  const selectedRole = roles?.roleVersions.find((role) => role.id === roleVersionId);
  // Until the user edits the App list, it follows the role's suggestions.
  const suggestedAppRefs = useMemo(() => {
    const preferred = new Set(suggestedMcpServerRefs(selectedRole));
    const eligible = new Set(appServers.map((server) => server.name));
    return [...preferred].filter((ref) => eligible.has(ref));
  }, [appServers, selectedRole]);
  const appRefs = appsEdited ? pickedAppRefs : suggestedAppRefs;
  const shownAppName = (name: string) => appServers.find(server => server.name === name)?.config?.shownName || name;
  const draftPinnedRoleVersionId = draft?.payload.roleVersionId === roleVersionId
    ? roleVersionId
    : '';
  const selectableRoles = useMemo(
    () => rolePickerVersions(roles, draftPinnedRoleVersionId),
    [draftPinnedRoleVersionId, roles],
  );
  const selectedRoleUnavailable = Boolean(roleVersionId && roles && !selectedRole);
  const flowNames = distinctFlowNames(flows);
  const selectedCore = flows.find((flow) => flow.id === coreFlowRef);
  const primaryRoleBehavior = selectedRole?.behaviorSlots.find((slot) => slot.key === 'primary');
  const roleDefaultCore = selectedRole?.coreFlowTemplate ?? primaryRoleBehavior?.flowTemplate;
  const effectiveCore = selectedCore ?? roleDefaultCore;
  const selectedBehaviors = flows.filter((flow) => behaviorFlowRefs.includes(flow.id));
  const requiredBehaviorCount = selectedRole?.behaviorSlots.length ?? 0;
  const initialMemories = memories.map((value) => value.trim()).filter(Boolean);
  const avatarValid = validOptionalUrl(avatarUrl);
  const dirty = Boolean(
    name || mission || avatarUrl || roleVersionId || coreFlowRef
    || behaviorFlowRefs.length || appRefs.length || initialMemories.length,
  );

  const reset = () => {
    roleRequestRef.current.controller?.abort();
    setStep(0);
    setRoles(null);
    setFlows([]);
    setName('');
    setMission('');
    setAvatarUrl('');
    setRoleVersionId('');
    setCoreFlowRef('');
    setBehaviorFlowRefs([]);
    setPickedAppRefs([]);
    setAppsEdited(false);
    setMemories(['']);
    setReadiness({});
    setLoadingReadiness(new Set());
    setError(null);
    setStatus(null);
    setRoleRefreshError(null);
    setSetupCheck(null);
    setDraftRecord(null);
    resumedDraftRef.current = null;
    setIdempotencyKey(uuidv4());
  };

  useEffect(() => {
    if (!open || !draft) {
      resumedDraftRef.current = null;
      return;
    }
    if (
      resumedDraftRef.current?.id === draft.id
      && resumedDraftRef.current.workspaceId === draft.workspaceId
    ) return;
    // Restore once per editing session. Locale changes and background draft
    // refreshes must preserve local edits and the revision used for conflicts.
    resumedDraftRef.current = { id: draft.id, workspaceId: draft.workspaceId };
    setDraftRecord(draft);
    // Older seven-step drafts map safely into the five-step default flow.
    setStep(Math.min(draft.payload.step, 4));
    setName(draft.payload.name);
    setMission(draft.payload.mission);
    setAvatarUrl(draft.payload.avatarUrl);
    setRoleVersionId(draft.payload.roleVersionId);
    setCoreFlowRef(draft.payload.coreFlowRef);
    setBehaviorFlowRefs(draft.payload.behaviorFlowRefs);
    setPickedAppRefs(draft.payload.appRefs);
    setAppsEdited(draft.payload.appsEdited);
    setMemories(draft.payload.memories.length ? draft.payload.memories : ['']);
    setIdempotencyKey(draft.payload.idempotencyKey);
    setStatus('personas.create.draftResumed');
  }, [draft, open]);

  const requestRoles = useCallback((initialize: boolean): Promise<void> => {
    lastRoleRefreshAtRef.current = Date.now();
    roleRequestRef.current.controller?.abort();
    const controller = new AbortController();
    const sequence = roleRequestRef.current.sequence + 1;
    roleRequestRef.current = { sequence, controller };

    return personasService.roles(controller.signal).then((nextRoles) => {
      if (
        controller.signal.aborted
        || sequence !== roleRequestRef.current.sequence
      ) return;
      setRoles(nextRoles);
      if (initialize) {
        setRoleVersionId((current) => current || rolePickerVersions(nextRoles)[0]?.id || '');
      }
    }, (cause) => {
      if (controller.signal.aborted) return;
      const message = cause instanceof Error
        ? cause.message
        : tRef.current('personas.create.refreshRolesFailed');
      setRoleRefreshError(message);
      throw cause;
    });
  }, []);

  const refreshRoles = useCallback(async (
    initialize = false,
    force = false,
  ): Promise<void> => {
    if (!force && !initialize && Date.now() - lastRoleRefreshAtRef.current < 250) return;
    setRoleRefreshError(null);
    await requestRoles(initialize);
  }, [requestRoles]);

  const [loadedOpen, setLoadedOpen] = useState(false);
  if (open !== loadedOpen) {
    setLoadedOpen(open);
    if (open) {
      setLoading(true);
      setError(null);
      setRoleRefreshError(null);
    }
  }

  useEffect(() => {
    if (!open) {
      roleRequestRef.current.controller?.abort();
      return;
    }

    let cancelled = false;
    void Promise.all([
      requestRoles(true),
      flowService.loadFlows(),
    ])
      .then(([, nextFlows]) => {
        if (cancelled) return;
        const sharedFlows = nextFlows.filter((flow) => !flow.personaOwnership);
        setFlows(sharedFlows);
      })
      .catch((cause) => {
        if (cancelled || roleRequestRef.current.controller?.signal.aborted) return;
        setError(cause instanceof Error
          ? cause.message
          : tRef.current('personas.action.failed'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      roleRequestRef.current.controller?.abort();
    };
  }, [open, requestRoles]);

  useEffect(() => {
    if (!open) return;
    const refresh = () => {
      void refreshRoles(false).catch(() => undefined);
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [open, refreshRoles]);


  const wasOnAppsStepRef = useRef(false);
  useEffect(() => {
    const enteringApps = open && step === 2 && !wasOnAppsStepRef.current;
    wasOnAppsStepRef.current = open && step === 2;
    if (enteringApps) refreshApps();
  }, [open, refreshApps, step]);

  const refsToCheck = useMemo(
    () => [coreFlowRef, ...behaviorFlowRefs].filter(Boolean),
    [behaviorFlowRefs, coreFlowRef],
  );

  const readinessDeps = [open, refsToCheck, setupRefresh, t];
  const [readinessFor, setReadinessFor] = useState<readonly unknown[] | null>(null);
  if (!readinessFor || readinessDeps.some((dep, index) => dep !== readinessFor[index])) {
    setReadinessFor(readinessDeps);
    if (open) {
      setReadiness({});
      setLoadingReadiness(new Set(refsToCheck));
    }
  }

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void Promise.all(refsToCheck.map(async (ref) => {
      try {
        return [ref, await personasService.flowReadiness(ref, {
          allowModelFallback: true,
        })] as const;
      } catch (cause) {
        return [ref, {
          state: 'invalid' as const,
          issues: [cause instanceof Error ? cause.message : t('personas.create.readinessFailed')],
        }] as const;
      }
    })).then((results) => {
      if (cancelled) return;
      setReadiness(Object.fromEntries(results));
      setLoadingReadiness(new Set());
    });
    return () => { cancelled = true; };
  }, [open, refsToCheck, setupRefresh, t]);

  const setRole = (id: string) => {
    setRoleVersionId(id);
    setAppsEdited(false);
  };

  const setupInput = useMemo(() => ({
    roleVersionId,
    ...(coreFlowRef ? { coreFlowRef } : {}),
    behaviorFlowRefs,
  }), [roleVersionId, coreFlowRef, behaviorFlowRefs]);
  const setupKey = JSON.stringify([setupInput, setupRefresh]);
  const setupResult = setupCheck?.key === setupKey ? setupCheck.result : null;
  useEffect(() => {
    if (!open || !roleVersionId) return;
    const controller = new AbortController();
    void personasService.creationReadiness(setupInput, controller.signal).then((result) => {
      if (!controller.signal.aborted) setSetupCheck({ key: setupKey, result });
    }).catch(() => {
      if (!controller.signal.aborted) setSetupCheck({
        key: setupKey,
        result: { state: 'invalid', issues: [tRef.current('personas.create.setupCheckFailed')], models: [] },
      });
    });
    return () => controller.abort();
  }, [open, roleVersionId, setupInput, setupKey]);

  useEffect(() => {
    if (!open) return;
    const refresh = () => {
      if (document.visibilityState !== 'hidden') setSetupRefresh((value) => value + 1);
    };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [open]);

  const toggleBehavior = (id: string) => {
    setBehaviorFlowRefs((current) => current.includes(id)
      ? current.filter((ref) => ref !== id)
      : [...current, id]);
  };

  const toggleApp = (name: string) => {
    setAppsEdited(true);
    setPickedAppRefs((picked) => {
      const current = appsEdited ? picked : suggestedAppRefs;
      return current.includes(name)
        ? current.filter((ref) => ref !== name)
        : [...current, name];
    });
  };

  const flowReady = (ref: string) => readiness[ref]?.state === 'ready';
  const stepValid = [
    Boolean(name.trim()) && avatarValid,
    Boolean(selectedRole) && setupResult?.state === 'ready',
    true,
    behaviorFlowRefs.every(flowReady),
    Boolean(name.trim() && selectedRole && effectiveCore)
      && (!coreFlowRef || flowReady(coreFlowRef))
      && setupResult?.state === 'ready'
      && behaviorFlowRefs.every(flowReady),
  ][step];

  const draftPayload = (): PersonaCreationDraftPayload => ({
    step,
    name,
    mission,
    avatarUrl,
    roleVersionId,
    coreFlowRef,
    behaviorFlowRefs,
    appRefs,
    appsEdited,
    memories,
    idempotencyKey,
  });

  const saveDraft = async () => {
    setSavingDraft(true);
    setError(null);
    setStatus('personas.create.savingDraft');
    try {
      const payload = draftPayload();
      const saved = draftRecord
        ? await personasService.updateDraft(draftRecord.id, {
            expectedRevision: draftRecord.revision,
            payload,
          })
        : await personasService.createDraft({
            // The final-create key is stable for this wizard session, so a
            // transient POST retry addresses the same draft record.
            id: `draft_${idempotencyKey.replaceAll('-', '')}`,
            payload,
          });
      setDraftRecord(saved);
      setStatus('personas.create.draftSaved');
      reset();
      onDraftSaved(saved);
    } catch (cause) {
      const message = cause instanceof PersonasApiError && cause.status === 409
        ? t('personas.create.draftConflict')
        : cause instanceof Error
          ? cause.message
          : t('personas.create.draftSaveFailed');
      setError(message);
      setStatus(null);
    } finally {
      setSavingDraft(false);
    }
  };

  const discardAndClose = async () => {
    setSavingDraft(true);
    setError(null);
    try {
      if (draftRecord) {
        await personasService.deleteDraft(draftRecord.id, {
          expectedRevision: draftRecord.revision,
        });
        onDraftDiscarded(draftRecord.id);
      }
      setConfirmCancel(false);
      reset();
      onClose();
    } catch (cause) {
      setConfirmCancel(false);
      setError(cause instanceof PersonasApiError && cause.status === 409
        ? t('personas.create.draftConflict')
        : cause instanceof Error
          ? cause.message
          : t('personas.create.draftDiscardFailed'));
    } finally {
      setSavingDraft(false);
    }
  };

  const requestClose = () => {
    if (saving || savingDraft) return;
    if (dirty) setConfirmCancel(true);
    else {
      reset();
      onClose();
    }
  };

  const submit = async () => {
    if (!stepValid || !selectedRole || !effectiveCore) return;
    setSaving(true);
    setError(null);
    try {
      const detail = await personasService.create({
        name: name.trim(),
        roleVersionId,
        appRefs,
        behaviorFlowRefs,
        ...(coreFlowRef ? { coreFlowRef } : {}),
        ...(mission.trim() ? { mission: mission.trim() } : {}),
        ...(avatarUrl.trim() ? { presentation: { avatarUrl: avatarUrl.trim() } } : {}),
        idempotencyKey,
        ...(initialMemories.length
          ? { initialMemories: initialMemories.map((content) => ({ content })) }
          : {}),
      });
      if (draftRecord) {
        try {
          await personasService.deleteDraft(draftRecord.id, {
            expectedRevision: draftRecord.revision,
          });
          onDraftDiscarded(draftRecord.id);
        } catch {
          // Persona creation succeeded; draft cleanup must never trigger a duplicate publish retry.
        }
      }
      reset();
      onCreated(detail);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('personas.action.failed'));
    } finally {
      setSaving(false);
    }
  };

  const builderHref = (flowRef: string) => personaFlowBuilderUrl(
    flowRef,
    '/personas?create=1',
  );

  return (
    <>
      <Dialog
        open={open}
        onClose={requestClose}
        fullScreen={fullScreen}
        fullWidth
        maxWidth="lg"
        aria-labelledby={`${dialogId}-title`}
      >
        <DialogTitle id={`${dialogId}-title`}>{t('personas.create.title')}</DialogTitle>
        {loading && <LinearProgress />}
        <DialogContent dividers>
          <Stack spacing={3}>
            <Stepper activeStep={step} alternativeLabel={!fullScreen} orientation={fullScreen ? 'vertical' : 'horizontal'}>
              {steps.map((label) => <Step key={label}><StepLabel>{label}</StepLabel></Step>)}
            </Stepper>
            {error && <Alert severity="error" role="alert">{error}</Alert>}
            {status && <Alert severity="info" role="status" aria-live="polite">{t(status)}</Alert>}
            {roleRefreshError && (
              <Alert
                severity="warning"
                action={(
                  <Button onClick={() => void refreshRoles(false, true).catch(() => undefined)}>
                    {t('personas.create.refreshRoles')}
                  </Button>
                )}
              >
                {roleRefreshError}
              </Alert>
            )}
            {selectedRoleUnavailable && (
              <Alert severity="warning" role="alert">
                {t('personas.create.roleUnavailable')}
              </Alert>
            )}
            {(step === 1 || step === 4) && selectedRole && (
              <Alert severity={!setupResult ? 'info' : setupResult.state === 'ready' ? 'success' : 'warning'} role="status">
                <Typography sx={{ fontWeight: 700 }}>{t(!setupResult
                  ? 'personas.create.checkingSetup'
                  : setupResult.state === 'ready' ? 'personas.create.setupReady' : 'personas.create.setupNeedsAttention')}</Typography>
                {setupResult?.state === 'ready' && setupResult.models.length > 0 && (
                  <Typography variant="body2">{t('personas.create.setupModels', { models: setupResult.models.join(', ') })}</Typography>
                )}
                {setupResult?.state === 'invalid' && <>
                  <Typography variant="body2">{t('personas.create.setupHelp')}</Typography>
                  <Box component="details" sx={{ mt: 1 }}>
                    <Box component="summary">{t('personas.create.setupDetails')}</Box>
                    {setupResult.issues.map((issue) => <Typography variant="body2" key={issue}>{issue}</Typography>)}
                  </Box>
                  <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap",  mt: 1 }}>
                    <Button component={Link} href={withWorkspaceUrl('/models')} target="_blank">{t('personas.create.configureModels')}</Button>
                    <Button component={Link} href={withWorkspaceUrl(`/roles/${encodeURIComponent(selectedRole.roleDefinitionId)}`)} target="_blank">{t('personas.create.openRole')}</Button>
                    <Button onClick={() => setSetupRefresh((value) => value + 1)}>{t('personas.retry')}</Button>
                  </Stack>
                </>}
              </Alert>
            )}

            {step === 0 && (
              <Stack spacing={2}>
                <Typography variant="h5" component="h3" ref={stepHeadingRef} tabIndex={-1}>{t('personas.create.identity.title')}</Typography>
                <Typography color="text.secondary">{t('personas.create.identity.help')}</Typography>
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ alignItems: { sm: 'center' } }}>
                  <Avatar src={avatarUrl || undefined} sx={{ width: 88, height: 88 }}>
                    {name.trim().slice(0, 1).toUpperCase()}
                  </Avatar>
                  <Stack spacing={2} sx={{ flex: 1 }}>
                    <TextField autoFocus required label={t('personas.create.name')} helperText={nearLimit(name, NAME_MAX_LENGTH)} value={name} slotProps={{ htmlInput: { maxLength: NAME_MAX_LENGTH } }} onChange={(event) => setName(event.target.value)} />
                    <TextField label={t('personas.create.picture')} helperText={avatarValid ? nearLimit(avatarUrl, LINK_MAX_LENGTH) ?? t('personas.create.pictureHelp') : t('personas.create.pictureInvalid')} error={!avatarValid} value={avatarUrl} slotProps={{ htmlInput: { maxLength: LINK_MAX_LENGTH } }} onChange={(event) => setAvatarUrl(event.target.value)} />
                  </Stack>
                </Stack>
                <TextField label={t('personas.create.purpose')} helperText={nearLimit(mission, LONG_TEXT_MAX_LENGTH) ?? t('personas.create.purposeHelp')} value={mission} slotProps={{ htmlInput: { maxLength: LONG_TEXT_MAX_LENGTH } }} onChange={(event) => setMission(event.target.value)} multiline minRows={2} />
              </Stack>
            )}

            {step === 1 && (
              <Stack spacing={2}>
                <Box>
                  <Typography variant="h5" component="h3" ref={stepHeadingRef} tabIndex={-1}>{t('personas.create.roleTitle')}</Typography>
                  <Typography color="text.secondary">{t('personas.create.roleHelp')}</Typography>
                </Box>
                <CardPickerGrid
                  searchable
                  selectionMode="single"
                  autoFocusSearch={false}
                  ariaLabel={t('personas.create.roleTitle')}
                  emptyMessage={t('personas.create.noRolesHelp')}
                  isLoading={!roles && loading}
                  items={selectableRoles.map((role) => ({
                    key: role.id,
                    label: role.name,
                    selected: roleVersionId === role.id,
                    searchText: `${role.name} ${role.mission}`,
                    onSelect: () => setRole(role.id),
                    content: <RoleVersionCard role={role} selected={roleVersionId === role.id} plainLanguage />,
                  }))}
                />
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                  <Button component={Link} href={withWorkspaceUrl('/roles/new')} target="_blank" startIcon={<AddRounded />}>{t('personas.create.newRole')}</Button>
                  <Button startIcon={<ActionIcon.Refresh />} onClick={() => void refreshRoles(false, true).catch(() => undefined)}>{t('personas.create.refreshRoles')}</Button>
                </Stack>
              </Stack>
            )}

            {step === 3 && (
              <Stack spacing={2}>
                <Box>
                  <Typography variant="h5" component="h3" ref={stepHeadingRef} tabIndex={-1}>{t('personas.create.behaviorsTitle')}</Typography>
                  <Typography color="text.secondary">{t('personas.create.behaviorsHelp')}</Typography>
                </Box>
                {selectedBehaviors.map((flow) => readiness[flow.id]?.state !== 'ready' && (
                  <ReadinessNotice key={flow.id} readiness={readiness[flow.id] ?? EMPTY_READINESS} loading={loadingReadiness.has(flow.id)} repairHref={builderHref(flow.id)} name={flow.name} />
                ))}
                <CardPickerGrid
                  searchable
                  selectionMode="multiple"
                  autoFocusSearch={false}
                  ariaLabel={t('personas.create.behaviorsTitle')}
                  items={flows.filter((flow) => flow.id !== coreFlowRef).map((flow) => ({
                    key: flow.id,
                    label: flowNames.get(flow.id)!,
                    selected: behaviorFlowRefs.includes(flow.id),
                    searchText: `${flow.name} ${flow.description ?? ''}`,
                    onSelect: () => toggleBehavior(flow.id),
                    content: <FlowCard flow={flow} selected={behaviorFlowRefs.includes(flow.id)} pickerMode selectionManaged onSelect={() => {}} />,
                  }))}
                />
              </Stack>
            )}

            {step === 2 && (
              <Stack spacing={2}>
                <Box>
                  <Typography variant="h5" component="h3" ref={stepHeadingRef} tabIndex={-1}>{t('personas.create.appsTitle')}</Typography>
                  <Typography color="text.secondary">{t('personas.create.appsHelp')}</Typography>
                </Box>
                {appsError && <Alert severity="warning">{appsError}</Alert>}
                <Box
                  sx={{
                    border: 1,
                    borderColor: appRefs.length ? 'primary.main' : 'divider',
                    bgcolor: appRefs.length ? 'primary.main' : 'transparent',
                    color: appRefs.length ? 'primary.contrastText' : 'text.secondary',
                    borderRadius: 2.5,
                    px: 2,
                    py: 1.5,
                  }}
                  aria-live="polite"
                >
                  <Typography variant="subtitle2" sx={{ fontWeight: 750 }}>
                    {t('personas.create.appsSelected', { count: appRefs.length })}
                  </Typography>
                  {appRefs.length > 0 && (
                    <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap",  mt: 1 }}>
                      {appRefs.map((ref) => (
                        <Chip
                          key={ref}
                          label={shownAppName(ref)}
                          color="default"
                          onDelete={() => toggleApp(ref)}
                          sx={{ bgcolor: 'background.paper', color: 'text.primary', fontWeight: 650 }}
                        />
                      ))}
                    </Stack>
                  )}
                </Box>
                <Button
                  sx={{ alignSelf: 'flex-start' }}
                  startIcon={<ActionIcon.Refresh />}
                  disabled={appsLoading || appsRefreshing}
                  onClick={refreshApps}
                >
                  {t('personas.create.refreshApps')}
                </Button>
                <CardPickerGrid
                  searchable
                  selectionMode="multiple"
                  autoFocusSearch={false}
                  ariaLabel={t('personas.create.appsTitle')}
                  isLoading={appsLoading || appsRefreshing}
                  emptyMessage={t('personas.apps.noEligible')}
                  items={appServers.map((server) => ({
                    key: server.name,
                    label: server.config?.shownName || server.name,
                    selected: appRefs.includes(server.name),
                    searchText: `${server.config?.shownName || ''} ${server.name} ${server.config?.rootPath ?? ''}`,
                    onSelect: () => toggleApp(server.name),
                    content: <ServerCard name={server.name} status={server.error ? 'error' : 'connected'} path={server.config?.rootPath ?? ''} enabled={server.config ? !server.config.disabled : true} transport={server.config?.transport ?? 'stdio'} pickerMode selectionManaged selected={appRefs.includes(server.name)} serverConfig={server.config} onClick={() => {}} />,
                  }))}
                />
              </Stack>
            )}

            {step === 4 && (
              <Stack spacing={2}>
                <Box>
                  <Typography variant="h5" component="h3" ref={stepHeadingRef} tabIndex={-1}>{t('personas.create.reviewTitle')}</Typography>
                  <Typography color="text.secondary">{t('personas.create.reviewHelp')}</Typography>
                </Box>
                <Typography>{t('personas.create.reviewIdentity', { name: name.trim(), purpose: mission.trim() || t('personas.create.noPurpose') })}</Typography>
                <Typography>{t('personas.create.reviewRole', { role: selectedRole?.name ?? '' })}</Typography>
                <Typography>
                  {selectedCore
                    ? t('personas.create.reviewCoreOwned', { flow: selectedCore.name })
                    : t('personas.create.reviewCoreFromRole', {
                        flow: selectedRole?.coreFlowTemplate?.name
                          ?? (primaryRoleBehavior ? localizeRoleBehavior(primaryRoleBehavior, t).name : undefined)
                          ?? roleDefaultCore?.name
                          ?? '',
                      })}
                </Typography>
                {coreFlowRef && readiness[coreFlowRef]?.state !== 'ready' && (
                  <ReadinessNotice
                    readiness={readiness[coreFlowRef] ?? EMPTY_READINESS}
                    loading={loadingReadiness.has(coreFlowRef)}
                    repairHref={builderHref(coreFlowRef)}
                    name={selectedCore?.name}
                  />
                )}
                <Typography>
                  {t('personas.create.reviewRequiredBehaviors', {
                    count: requiredBehaviorCount,
                    flows: selectedRole?.behaviorSlots.map((slot) => localizeRoleBehavior(slot, t).name).join(', ') ?? '',
                  })}
                </Typography>
                <Typography>{selectedBehaviors.length ? t('personas.create.reviewSupplementalBehaviors', { count: selectedBehaviors.length, flows: selectedBehaviors.map((flow) => flowNames.get(flow.id)).join(', ') }) : t('personas.create.reviewNoSupplementalBehaviors')}</Typography>
                <Typography>{t('personas.create.reviewBehaviorTotal', { count: requiredBehaviorCount + selectedBehaviors.length })}</Typography>
                <Typography>{appRefs.length ? t('personas.create.reviewApps', { apps: appRefs.map(shownAppName).join(', ') }) : t('personas.create.reviewNoApps')}</Typography>
                <Typography color="text.secondary">{t('personas.create.memoryPostCreate')}</Typography>
                <Stack direction="row" spacing={1} sx={{ flexWrap: "wrap" }} useFlexGap>
                  {avatarUrl && <Chip avatar={<Avatar src={avatarUrl} />} label={t('personas.create.pictureChosen')} />}
                  {setupResult?.state === 'ready' && <Chip color="success" label={t('personas.create.ready')} />}
                </Stack>
              </Stack>
            )}
          </Stack>
        </DialogContent>
        <DialogActions sx={{ justifyContent: 'space-between', px: 3 }}>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            <Button disabled={saving || savingDraft} onClick={requestClose}>{t('personas.action.cancel')}</Button>
            <Button variant="outlined" disabled={saving || savingDraft} onClick={() => void saveDraft()}>
              {savingDraft ? t('personas.create.savingDraft') : t('personas.create.saveDraft')}
            </Button>
          </Stack>
          <Stack direction="row" spacing={1}>
            {step > 0 && <Button disabled={saving || savingDraft} onClick={() => setStep((current) => current - 1)}>{t('personas.create.back')}</Button>}
            {step < steps.length - 1 ? (
              <Button variant="contained" disabled={!stepValid || saving || savingDraft} onClick={() => setStep((current) => current + 1)}>
                {((step === 2 && appRefs.length === 0)
                  || (step === 3 && behaviorFlowRefs.length === 0))
                  ? t('personas.create.skip')
                  : t('personas.create.next')}
              </Button>
            ) : (
              <Button variant="contained" disabled={!stepValid || saving || savingDraft} onClick={() => void submit()}>
                {saving ? t('personas.create.creating') : t('personas.create.finish')}
              </Button>
            )}
          </Stack>
        </DialogActions>
      </Dialog>

      <Dialog open={confirmCancel} onClose={() => setConfirmCancel(false)} maxWidth="xs" fullWidth aria-describedby={`${dialogId}-discard-help`}>
        <DialogTitle>{t('personas.create.cancelTitle')}</DialogTitle>
        <DialogContent><Typography id={`${dialogId}-discard-help`}>{t('personas.create.cancelHelp')}</Typography></DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmCancel(false)}>{t('personas.create.keepEditing')}</Button>
          <Button color="error" disabled={savingDraft} onClick={() => void discardAndClose()}>{draftRecord ? t('personas.create.discardDraft') : t('personas.create.discard')}</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

function ReadinessNotice({
  readiness,
  loading,
  repairHref,
  name,
}: {
  readiness: PersonaFlowReadiness;
  loading: boolean;
  repairHref: string;
  name?: string;
}) {
  const { t } = useI18n();
  if (loading) return <Alert severity="info">{t('personas.create.checkingFlow', { name: name ?? '' })}</Alert>;
  if (readiness.state === 'ready') return <Alert severity="success">{t('personas.create.flowReady')}</Alert>;
  return (
    <Alert
      severity="warning"
      action={<Button component={Link} href={repairHref} target="_blank">{t('personas.create.repairFlow')}</Button>}
    >
      <Typography sx={{ fontWeight: 700 }}>{t('personas.create.flowNeedsAttention', { name: name ?? '' })}</Typography>
      {readiness.issues.map((issue) => <Typography key={issue} variant="body2">{issue}</Typography>)}
    </Alert>
  );
}
