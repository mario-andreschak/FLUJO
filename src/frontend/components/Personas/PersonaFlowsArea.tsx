"use client";

import {
  AddRounded,
  ArrowDownwardRounded,
  ArrowUpwardRounded,
  HistoryRounded,
  OpenInNewRounded,
} from '@mui/icons-material';
import {
  Alert,
  Box,
  Button,
  Card,
  CardActions,
  CardContent,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

import FlowCard, {
  FlowCardSkeleton,
} from '@/frontend/components/Flow/FlowDashboard/FlowCard';
import { distinctFlowNames } from '@/utils/shared/distinctNames';
import CardPickerDialog from '@/frontend/components/shared/CardPickerDialog';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useCardPicker } from '@/frontend/hooks/useCardPicker';
import { flowService } from '@/frontend/services/flow';
import {
  PersonasApiError,
  personasService,
  type PersonaDetail,
} from '@/frontend/services/personas';
import type { Flow } from '@/frontend/types/flow/flow';
import {
  personaFlowBuilderUrl,
  personaReturnPath,
} from '@/frontend/utils/personaFlowNavigation';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { localizeRoleBehavior } from '@/frontend/utils/roleBehaviorLabels';
import { localizePersonaFlow } from '@/frontend/utils/personaFlowLabels';
import type {
  BehaviorBinding,
  BehaviorRevision,
  PersonaBehaviorComposition,
  PersonaBehaviorFlowCard,
  PersonaComposition,
  PersonaFlowBinding,
  PersonaFlowCard,
  UpdatePersonaBehaviorComposition,
} from '@/shared/types/enduringAgent';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';

type PickerTarget =
  | { kind: 'core' }
  | { kind: 'behavior'; ref: string }
  | { kind: 'add' };

function updateBehavior(
  behavior: PersonaBehaviorComposition,
  index: number,
): UpdatePersonaBehaviorComposition | null {
  const binding = behavior.binding ?? (
    behavior.overrideFlowRef
      ? {
          mode: 'persona_copy' as const,
          ...(behavior.sourceFlowRef ? { sharedFlowRef: behavior.sourceFlowRef } : {}),
          personaFlowRef: behavior.overrideFlowRef,
        }
      : behavior.sourceFlowRef
        ? { mode: 'shared' as const, sharedFlowRef: behavior.sourceFlowRef }
        : null
  );
  if (!binding) return null;
  return {
    ref: behavior.ref,
    ...(behavior.slotKey ? { slotKey: behavior.slotKey } : {}),
    name: behavior.name,
    ...(behavior.description ? { description: behavior.description } : {}),
    order: behavior.order ?? index,
    binding,
  };
}

export default function PersonaFlowsArea({
  detail,
  onChanged,
}: {
  detail: PersonaDetail;
  onChanged: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [composition, setComposition] = useState<PersonaComposition | null>(null);
  const [flows, setFlows] = useState<Flow[]>([]);
  const [picker, setPicker] = useState<PickerTarget | null>(null);
  const [rename, setRename] = useState<PersonaBehaviorFlowCard | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchArea = useCallback((isCurrent: () => boolean = () => true) => Promise.all([
    personasService.getComposition(detail.persona.id),
    flowService.loadFlows({ refresh: true }),
  ]).then(([nextComposition, nextFlows]) => {
    if (!isCurrent()) return false;
    setComposition(nextComposition);
    setFlows(nextFlows);
    return true;
  }, (cause) => {
    if (isCurrent()) setError(cause instanceof Error ? cause.message : t('personas.flows.loadFailed'));
    return false;
  }), [detail.persona.id, t]);

  const load = async (background = false) => {
    if (!background) setLoading(true);
    setError(null);
    const loaded = await fetchArea();
    if (!background) setLoading(false);
    return loaded;
  };

  const [loadedFor, setLoadedFor] = useState(detail.persona.id);
  if (loadedFor !== detail.persona.id) {
    setLoadedFor(detail.persona.id);
    setLoading(true);
    setError(null);
  }
  useEffect(() => {
    let current = true;
    void fetchArea(() => current).then(() => {
      if (current) setLoading(false);
    });
    return () => { current = false; };
  }, [fetchArea]);

  const isSaved = (flowId?: string) => flows.some((flow) => flow.id === flowId);

  const pickerModel = useCardPicker<Flow>(
    'flows',
    flows.filter((flow) => !flow.personaOwnership || (
      picker?.kind === 'add'
      && flow.personaOwnership.personaId === detail.persona.id
      && flow.id !== composition?.coreFlowRef
    )).map((flow) => localizePersonaFlow(flow, detail.persona, t)),
  );

  const persistBehaviors = async (
    next: PersonaBehaviorComposition[],
    expectedUpdatedAt = composition!.expectedUpdatedAt,
  ) => {
    const behaviors = next
      .map(updateBehavior)
      .filter((item): item is UpdatePersonaBehaviorComposition => item !== null)
      .map((item, order) => ({ ...item, order }));
    return personasService.updateComposition(detail.persona.id, {
      expectedUpdatedAt,
      behaviors,
    });
  };

  const complete = async (action: () => Promise<PersonaComposition>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      setComposition(await action());
      setPicker(null);
      setRename(null);
      await onChanged();
    } catch (cause) {
      // Refresh the concurrency guard without unmounting the open draft or
      // clearing its failure guidance after a successful refresh.
      if (await load(true)) {
        setError(cause instanceof PersonasApiError && cause.status === 409
          ? t('personas.flows.changed')
          : cause instanceof Error ? cause.message : t('personas.action.failed'));
      }
    } finally {
      setBusy(false);
    }
  };

  const applyFlow = (flow: Flow) => complete(async () => {
    if (!composition || !picker) throw new Error(t('personas.flows.loadFailed'));
    if (picker.kind === 'add') {
      return personasService.addBehavior(detail.persona.id, {
        expectedUpdatedAt: composition.expectedUpdatedAt,
        sourceFlowRef: flow.id,
        mode: 'shared',
      });
    }
    if (picker.kind === 'core') {
      return personasService.updateComposition(detail.persona.id, {
        expectedUpdatedAt: composition.expectedUpdatedAt,
        coreFlowRef: flow.id,
      });
    }
    const binding: PersonaFlowBinding = { mode: 'shared', sharedFlowRef: flow.id };
    const existing = composition.behaviors.map((behavior) => ({ ...behavior }));
    {
      const index = existing.findIndex((behavior) => behavior.ref === picker.ref);
      if (index < 0) throw new Error(t('personas.behaviors.missing'));
      existing[index] = {
        ...existing[index],
        binding,
        sourceFlowRef: flow.id,
        overrideFlowRef: undefined,
      };
    }
    return persistBehaviors(existing);
  });

  const copyFlow = (flow: Flow) => complete(async () => {
    if (!composition || !picker) throw new Error(t('personas.flows.loadFailed'));
    if (picker.kind === 'add') {
      return personasService.addBehavior(detail.persona.id, {
        expectedUpdatedAt: composition.expectedUpdatedAt,
        sourceFlowRef: flow.id,
        mode: 'persona_copy',
      });
    }
    const result = await personasService.copyCompositionFlow(detail.persona.id, {
      expectedUpdatedAt: composition.expectedUpdatedAt,
      target: picker.kind === 'core' ? 'core' : 'behavior',
      ...(picker.kind !== 'core' ? { behaviorRef: picker.ref } : {}),
      sourceFlowRef: flow.id,
    });
    setFlows((current) => [...current, result.flow as Flow]);
    return result.composition;
  });

  const move = (ref: string, delta: number) => {
    if (!composition) return;
    const next = [...composition.behaviors];
    const visibleIndex = visibleCards.findIndex((card) => card.ref === ref);
    const index = next.findIndex((behavior) => behavior.ref === ref);
    const target = next.findIndex((behavior) => behavior.ref === visibleCards[visibleIndex + delta]?.ref);
    if (index < 0 || target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    void complete(() => persistBehaviors(next));
  };

  const remove = (ref: string) => {
    if (!composition) return;
    void complete(() => persistBehaviors(
      composition.behaviors.filter((behavior) => behavior.ref !== ref),
    ));
  };

  const reset = (card: PersonaBehaviorFlowCard) => {
    if (!composition || card.binding.mode !== 'persona_copy' || !card.binding.sharedFlowRef) return;
    const next = composition.behaviors.map((behavior) => behavior.ref === card.ref
      ? {
          ...behavior,
          binding: {
            mode: 'shared' as const,
            sharedFlowRef: card.binding.sharedFlowRef!,
          },
          sourceFlowRef: card.binding.sharedFlowRef,
          overrideFlowRef: undefined,
        }
      : behavior);
    void complete(() => persistBehaviors(next));
  };

  const resetCore = () => {
    if (!composition || composition.core?.binding.mode !== 'persona_copy') return;
    const sharedFlowRef = composition.core.binding.sharedFlowRef;
    if (!sharedFlowRef) return;
    void complete(() => personasService.updateComposition(detail.persona.id, {
      expectedUpdatedAt: composition.expectedUpdatedAt,
      coreFlowRef: sharedFlowRef,
    }));
  };

  const saveRename = () => {
    if (!composition || !rename || !renameValue.trim()) return;
    const next = composition.behaviors.map((behavior) => behavior.ref === rename.ref
      ? { ...behavior, name: renameValue.trim() }
      : behavior);
    void complete(() => persistBehaviors(next));
  };

  const activateVersion = async (
    binding: BehaviorBinding,
    revision: BehaviorRevision,
  ) => {
    if (busy || binding.activeRevisionId === revision.id) return;
    setBusy(true);
    setError(null);
    try {
      await personasService.activateBehavior(detail.persona.id, binding.id, {
        revisionId: revision.id,
        expectedActiveRevisionId: binding.activeRevisionId,
      });
      await onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('personas.action.failed'));
      await onChanged().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  const visibleCards = composition?.behaviorCards.filter((card) => (
    card.slotKey !== 'primary' || !composition.core
  )) ?? [];
  const pickerNames = distinctFlowNames(pickerModel.items);
  const pickerItems = pickerModel.items.map((flow) => ({
    key: flow.id,
    label: pickerNames.get(flow.id)!,
    searchText: `${flow.name} ${flow.description ?? ''}`,
    content: (
      <Stack role="group" aria-label={pickerNames.get(flow.id)} spacing={1.25} sx={{ height: '100%' }}>
        <FlowCard flow={flow} selected={false} pickerMode selectionManaged onSelect={() => {}} />
        {flow.personaOwnership && <Typography variant="body2">{t('personas.behaviors.ownedCopyHelp')}</Typography>}
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          <Button fullWidth disabled={busy || !!flow.personaOwnership} variant="contained" onClick={() => void applyFlow(flow)}>
            {t('personas.behaviors.useShared')}
          </Button>
          <Button fullWidth disabled={busy} variant="outlined" startIcon={<ActionIcon.Copy />} onClick={() => void copyFlow(flow)}>
            {t('personas.behaviors.makeCopy')}
          </Button>
        </Stack>
      </Stack>
    ),
  }));

  if (loading) {
    return (
      <Paper variant="outlined" sx={{ p: 4, borderRadius: 4 }}>
        <Stack sx={{ alignItems: "center" }} spacing={2} role="status">
          <CircularProgress aria-hidden="true" />
          <Typography color="text.secondary">{t('personas.flows.loading')}</Typography>
        </Stack>
      </Paper>
    );
  }
  if (!composition) {
    return <Alert severity="error" action={<Button onClick={() => void load()}>{t('personas.retry')}</Button>}>{error ?? t('personas.flows.loadFailed')}</Alert>;
  }

  return (
    <Stack spacing={2}>
      {error && <Alert severity="error" onClose={() => setError(null)}>{error}</Alert>}
      {composition.appIssues?.map((issue) => (
        <Alert key={issue.name} severity="warning">
          {t(issue.problem === 'missing' ? 'personas.flows.appMissing' : 'personas.flows.appDisabled', { name: issue.name })}
        </Alert>
      ))}
      <Alert severity="info">{t('personas.behaviors.futureActivity')}</Alert>
      <Button component={Link} href={withWorkspaceUrl(`/harness?personaId=${encodeURIComponent(detail.persona.id)}`)}>{t('harness.versions')}</Button>
      <FlowSection
        title={t('personas.behaviors.core')}
        description={t('personas.behaviors.coreContext')}
        card={composition.core}
        busy={busy}
        onChange={() => setPicker({ kind: 'core' })}
        onReset={composition.core?.binding.mode === 'persona_copy'
          && isSaved(composition.core.binding.sharedFlowRef)
          ? resetCore
          : undefined}
        personaId={detail.persona.id}
        personaName={detail.persona.name}
      />
      {composition.core && detail.behaviorBindings.filter((binding) => binding.slotKey === 'primary').map((binding) => (
        <BehaviorVersionHistory
          key={binding.id}
          persona={detail.persona}
          binding={binding}
          revisions={detail.behaviorRevisions.filter((revision) => revision.behaviorId === binding.id)
            .sort((left, right) => right.revision - left.revision)}
          busy={busy}
          onActivate={(revision) => void activateVersion(binding, revision)}
        />
      ))}
      <Paper variant="outlined" sx={{ p: { xs: 2, md: 3 }, borderRadius: 4 }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} sx={{ justifyContent: "space-between", gap: 1,  mb: 2 }}>
          <Box>
            <Typography variant="h5" component="h2" sx={{ fontWeight: 760 }}>{t('personas.behaviors.title')}</Typography>
            <Typography color="text.secondary">{t('personas.behaviors.description')}</Typography>
          </Box>
            <Button
              disabled={busy || composition.behaviors.length >= 64}
              startIcon={<AddRounded />}
              onClick={() => setPicker({ kind: 'add' })}
            >
              {t('personas.behaviors.add')}
            </Button>
        </Stack>
        {visibleCards.length === 0 ? (
          <Typography color="text.secondary">{t('personas.behaviors.empty')}</Typography>
        ) : (
          <Stack spacing={2}>
            {visibleCards.map((card, index) => {
              const label = localizeRoleBehavior({ key: card.slotKey, name: card.name, description: card.description }, t);
              const binding = detail.behaviorBindings.find((candidate) => candidate.id === card.ref);
              const revisions = detail.behaviorRevisions
                .filter((revision) => revision.behaviorId === card.ref)
                .sort((left, right) => right.revision - left.revision);
              return (
                <Card key={card.ref} variant="outlined" sx={{ borderRadius: 3 }}>
                  <CardContent>
                    <Stack direction={{ xs: 'column', md: 'row' }} sx={{ justifyContent: "space-between", gap: 1 }}>
                      <Box>
                        <Typography variant="h6" component="h3" sx={{ fontWeight: 750 }}>{label.name}</Typography>
                        {card.slotKey === 'maintain_memory'
                          ? <Typography color="text.secondary">{t('personas.behaviors.maintenanceHelp')}</Typography>
                          : label.description && <Typography color="text.secondary">{label.description}</Typography>}
                      </Box>
                      <Stack direction="row" spacing={1} sx={{ flexWrap: "wrap" }} useFlexGap>
                        <BindingChip card={card} />
                        <Chip label={t(card.slotKey === 'maintain_memory'
                          ? 'personas.behaviors.maintenance'
                          : card.slotKey === 'primary' ? 'personas.behaviors.kind.core' : 'personas.behaviors.callable')} />
                        <ReadinessChip card={card} />
                      </Stack>
                    </Stack>
                    <Box sx={{ mt: 2 }}>
                      {card.flow
                        ? <FlowCard flow={localizePersonaFlow(card.flow as Flow, detail.persona, t)} selected pickerMode selectionManaged onSelect={() => {}} />
                        : <Alert severity="warning">{t('personas.behaviors.missing')}</Alert>}
                    </Box>
                    <ReadinessHelp card={card} />
                    {binding && revisions.length > 0 && (
                      <BehaviorVersionHistory
                        persona={detail.persona}
                        binding={binding}
                        revisions={revisions}
                        busy={busy}
                        onActivate={(revision) => void activateVersion(binding, revision)}
                      />
                    )}
                  </CardContent>
                  <CardActions sx={{ flexWrap: 'wrap', gap: 0.5, px: 2, pb: 2 }}>
                    <Button component={Link} href={withWorkspaceUrl(`/harness?personaId=${encodeURIComponent(detail.persona.id)}&behaviorId=${encodeURIComponent(card.ref)}`)}>{t('harness.versions')}</Button>
                    <Button disabled={busy} onClick={() => setPicker({ kind: 'behavior', ref: card.ref })}>{card.flow ? t('personas.behaviors.change') : t('personas.behaviors.replace')}</Button>
                    <FlowLinks card={card} personaId={detail.persona.id} />
                    <Button disabled={busy} startIcon={<ActionIcon.Edit />} onClick={() => { setRename(card); setRenameValue(card.name); }}>{t('personas.behaviors.rename')}</Button>
                    <Button disabled={busy || index === 0} aria-label={t('personas.behaviors.moveUp')} onClick={() => move(card.ref, -1)}><ArrowUpwardRounded /></Button>
                    <Button disabled={busy || index === visibleCards.length - 1} aria-label={t('personas.behaviors.moveDown')} onClick={() => move(card.ref, 1)}><ArrowDownwardRounded /></Button>
                    {card.binding.mode === 'persona_copy' && isSaved(card.binding.sharedFlowRef) && (
                      <Button disabled={busy} startIcon={<ActionIcon.Reset />} onClick={() => reset(card)}>{t('personas.behaviors.resetShared')}</Button>
                    )}
                    <Button color="error" disabled={busy} onClick={() => remove(card.ref)}>{t('personas.behaviors.remove')}</Button>
                  </CardActions>
                </Card>
              );
            })}
          </Stack>
        )}
      </Paper>

      <CardPickerDialog
        open={picker !== null}
        onClose={() => setPicker(null)}
        title={t('personas.behaviors.chooseFlow')}
        description={<>
          {error && <Box component="span" role="alert" sx={{ display: 'block', color: 'error.main', mb: 1 }}>{error}</Box>}
          {t('personas.behaviors.chooseHelp')}
        </>}
        searchable
        searchTerm={pickerModel.searchTerm}
        onSearchChange={pickerModel.setSearchTerm}
        searchPlaceholder={t('flows.dashboard.search')}
        isLoading={false}
        emptyMessage={t('chat.selector.empty')}
        skeleton={<FlowCardSkeleton />}
        items={pickerItems}
      />
      <Dialog open={rename !== null} onClose={() => setRename(null)} fullWidth maxWidth="sm">
        <DialogTitle>{t('personas.behaviors.rename')}</DialogTitle>
        <DialogContent dividers>
          {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
          <TextField autoFocus fullWidth label={t('personas.behaviors.name')} value={renameValue} onChange={(event) => setRenameValue(event.target.value)} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRename(null)}>{t('personas.action.cancel')}</Button>
          <Button variant="contained" disabled={!renameValue.trim() || busy} onClick={saveRename}>{t('personas.action.save')}</Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}

function BehaviorVersionHistory({
  persona,
  binding,
  revisions,
  busy,
  onActivate,
}: {
  persona: { id: string; name: string };
  binding: BehaviorBinding;
  revisions: BehaviorRevision[];
  busy: boolean;
  onActivate: (revision: BehaviorRevision) => void;
}) {
  const { t, formatDate } = useI18n();
  return (
    <Box
      component="details"
      sx={{ mt: 2, borderTop: 1, borderColor: 'divider', pt: 1.5 }}
    >
      <Box
        component="summary"
        sx={{ cursor: 'pointer', fontWeight: 700, color: 'text.secondary' }}
      >
        {t('personas.behaviors.earlierVersions')}
      </Box>
      <Stack spacing={1} sx={{ mt: 1.5 }}>
        {revisions.map((revision) => {
          const current = revision.id === binding.activeRevisionId;
          return (
            <Paper key={revision.id} variant="outlined" sx={{ p: 1.5, borderRadius: 2 }}>
              <Stack
                direction={{ xs: 'column', sm: 'row' }}
                sx={{ justifyContent: "space-between", alignItems: { xs: 'stretch', sm: 'center' }, gap: 1 }}
              >
                <Box>
                  <Stack direction="row" spacing={0.75} sx={{ alignItems: "center", flexWrap: "wrap" }} useFlexGap>
                    <Typography sx={{ fontWeight: 700 }}>
                      {t('personas.behaviors.version', { version: revision.revision })}
                    </Typography>
                    {current && <Chip size="small" color="success" label={t('personas.behaviors.currentVersion')} />}
                  </Stack>
                  <Typography variant="body2">{localizePersonaFlow(revision.flowSnapshot as Flow, persona, t).name}</Typography>
                  <Typography variant="caption" color="text.secondary">
                    {t('personas.behaviors.versionCreated', {
                      date: formatDate(revision.createdAt, { dateStyle: 'medium', timeStyle: 'short' }),
                    })}
                  </Typography>
                </Box>
                {!current && (
                  <Button
                    size="small"
                    startIcon={<HistoryRounded />}
                    disabled={busy}
                    onClick={() => onActivate(revision)}
                  >
                    {t('personas.behaviors.useVersion')}
                  </Button>
                )}
              </Stack>
              {revision.contentHash && (
                <Box component="details" sx={{ mt: 1 }}>
                  <Box component="summary" sx={{ cursor: 'pointer', color: 'text.secondary', fontSize: 13 }}>
                    {t('personas.behaviors.versionAdvanced')}
                  </Box>
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{ overflowWrap: 'anywhere' }}
                  >
                    {t('personas.behaviors.versionFingerprint', { hash: revision.contentHash })}
                  </Typography>
                </Box>
              )}
            </Paper>
          );
        })}
      </Stack>
    </Box>
  );
}

function FlowSection({
  title,
  description,
  card,
  busy,
  onChange,
  onReset,
  personaId,
  personaName,
}: {
  title: string;
  description: string;
  card?: PersonaFlowCard;
  busy: boolean;
  onChange: () => void;
  onReset?: () => void;
  personaId: string;
  personaName: string;
}) {
  const { t } = useI18n();
  return (
    <Paper variant="outlined" sx={{ p: { xs: 2, md: 3 }, borderRadius: 4 }}>
      <Stack direction={{ xs: 'column', md: 'row' }} sx={{ justifyContent: "space-between", gap: 1 }}>
        <Box><Typography variant="h5" component="h2" sx={{ fontWeight: 760 }}>{title}</Typography><Typography color="text.secondary">{description}</Typography></Box>
        {card && (
          <Stack direction="row" spacing={1} sx={{ flexWrap: "wrap" }} useFlexGap>
            <OwnershipChip card={card} />
            <BindingChip card={card} />
            <ReadinessChip card={card} />
          </Stack>
        )}
      </Stack>
      <Box sx={{ mt: 2 }}>
        {card?.flow
          ? <FlowCard flow={localizePersonaFlow(card.flow as Flow, { id: personaId, name: personaName }, t)} selected pickerMode selectionManaged onSelect={() => {}} />
          : <Alert severity="warning">{t('personas.behaviors.missing')}</Alert>}
      </Box>
      {card && <ReadinessHelp card={card} />}
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap",  mt: 1.5 }}>
        <Button disabled={busy} onClick={onChange}>{card?.flow ? t('personas.behaviors.change') : t('personas.behaviors.replace')}</Button>
        {card && <FlowLinks card={card} personaId={personaId} />}
        {onReset && (
          <Button disabled={busy} startIcon={<ActionIcon.Reset />} onClick={onReset}>
            {t('personas.behaviors.resetShared')}
          </Button>
        )}
      </Stack>
    </Paper>
  );
}

function OwnershipChip({ card }: { card: PersonaFlowCard }) {
  const { t } = useI18n();
  const kind = (card.flow as Flow | undefined)?.personaOwnership?.kind;
  if (!kind) return null;
  const label = {
    core: t('personas.behaviors.kind.core'),
    role_behavior: t('personas.behaviors.kind.role_behavior'),
    supplemental: t('personas.behaviors.kind.supplemental'),
    custom: t('personas.behaviors.kind.custom'),
  }[kind];
  return <Chip variant="outlined" label={label} />;
}

function BindingChip({ card }: { card: PersonaFlowCard }) {
  const { t } = useI18n();
  return <Chip variant="outlined" label={t(card.binding.mode === 'shared'
    ? 'personas.behaviors.sharedFlow' : 'personas.behaviors.personaCopy')} />;
}

function ReadinessHelp({ card }: { card: PersonaFlowCard }) {
  const { t } = useI18n();
  if (card.readiness.state !== 'invalid') return null;
  return (
    <Alert severity="warning" sx={{ mt: 1.5 }}>
      {t('personas.behaviors.repairHelp')}
      {card.readiness.issues.length > 0 && (
        <Box component="details" sx={{ mt: 1 }}>
          <Box component="summary" sx={{ cursor: 'pointer' }}>{t('personas.behaviors.repairDetails')}</Box>
          {card.readiness.issues.map((issue, index) => (
            <Typography key={index} variant="body2" sx={{ overflowWrap: 'anywhere' }}>{issue}</Typography>
          ))}
        </Box>
      )}
    </Alert>
  );
}

function ReadinessChip({ card }: { card: PersonaFlowCard }) {
  const { t } = useI18n();
  const color = card.readiness.state === 'ready' ? 'success' : card.readiness.state === 'missing' ? 'error' : 'warning';
  return <Chip color={color} label={t(`personas.behaviors.${card.readiness.state}`)} />;
}

function FlowLinks({ card, personaId }: { card: PersonaFlowCard; personaId: string }) {
  const { t } = useI18n();
  if (!card.flow || card.readiness.state === 'missing') return null;
  const builder = personaFlowBuilderUrl(
    card.effectiveFlowRef,
    personaReturnPath(personaId),
  );
  return (
    <>
      <Button component={Link} href={builder} startIcon={<OpenInNewRounded />}>{t('personas.behaviors.openBuilder')}</Button>
      <Button component={Link} href={withWorkspaceUrl(`/chat?flow=${encodeURIComponent(card.effectiveFlowRef)}`)} disabled={card.readiness.state !== 'ready'} startIcon={<ActionIcon.Run />}>{t('personas.behaviors.runTest')}</Button>
    </>
  );
}
