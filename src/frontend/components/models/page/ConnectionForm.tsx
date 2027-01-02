'use client';

import { useEffect, useRef, useState } from 'react';
import { Autocomplete, MenuItem, Stack, Typography, createFilterOptions } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import AntigravitySignInPanel, { type AntigravityAccountStatus } from '@/frontend/components/models/AntigravitySignInPanel';
import { profileLabel } from '@/frontend/components/models/providerLabel';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { Field, MainButton, MenuHeading, QuietButton, SheetFooter } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useFocusNext } from '@/frontend/hooks/useFocusNext';
import { runsElsewhere } from '@/shared/a2aModels';
import type { Model } from '@/shared/types/model';
import { antigravityInputs } from '@/shared/types/model/antigravityInputs';
import type { ModelChanges } from '@/shared/types/model/changes';
import { connectionOf } from '@/shared/types/model/connection';
import type { KeyAnswer } from '@/shared/types/model/keyCheck';
import { keyDestinationName } from '@/shared/types/model/keyDestination';
import { groupProviderProfiles } from '@/shared/types/model/providerGroups';
import { PROVIDER_PROFILES } from '@/shared/types/model/provider';
import {
  changesOf, draftOf, keyOf, problemsOf, profileOf, usualAddressOf, withService, withSharedKey, withTypedKey, type ConnectionDraft,
} from './connectionDraft';
import KeyField, { sharedKeyName } from './KeyField';
import { factsOfListed } from '@/shared/types/model/listedFacts';
import { listedModel, useListedModels, type ListedModels } from './useListedModels';

const SERVICES = groupProviderProfiles(PROVIDER_PROFILES.filter(({ provider }) => !runsElsewhere({ provider, id: '' })));

const matching = createFilterOptions<string>();

const accountStatus = (listed: ListedModels): AntigravityAccountStatus => {
  if (listed.kind === 'failed') return { kind: 'failed', error: listed.error };
  return { kind: listed.kind === 'listed' && listed.models.length ? 'signed_in' : 'loading' };
};

/** Service, address, key and model: they only work together, so they are the one part with a Save button. */
export default function ConnectionForm({ model, isNew = false, draft = draftOf(model), onDraft, onSave, keyAnswer }: {
  model: Model;
  isNew?: boolean;
  /** What the person typed and did not save yet. */
  draft?: ConnectionDraft;
  onDraft: (draft: ConnectionDraft | undefined) => void;
  /** Resolves to what went wrong, in words, or to nothing. */
  onSave: (changes: ModelChanges) => Promise<string | undefined>;
  /** What the service says about the key that was just saved. */
  keyAnswer?: KeyAnswer | 'asking';
}) {
  const { t } = useI18n();
  const { globalEnvVars, isLoading: envLoading } = useStorage();
  const [isAsked, setIsAsked] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [failed, setFailed] = useState<string>();
  const [isSaved, setIsSaved] = useState(false);
  const [savedNote, goOnAtNote] = useFocusNext<HTMLParagraphElement>();
  const form = useRef<HTMLFormElement>(null);
  const profile = profileOf(draft);
  const key = keyOf(draft, model);
  const sharedName = !envLoading ? sharedKeyName(key.value) : undefined;
  const isSharedGone = sharedName !== undefined && !Object.hasOwn(globalEnvVars, sharedName);
  const { listed, askAgain } = useListedModels(
    { id: model.id, name: draft.name, provider: draft.provider, adapter: draft.adapter, baseUrl: draft.baseUrl, ApiKey: draft.key ?? (key.belongsTo ? '' : undefined) ?? model.ApiKey },
    { wanted: true, keyIsMissing: !key.value.trim() || isSharedGone, keyChosenHere: draft.keyFor !== undefined },
  );
  const changes = changesOf(draft, model);
  const isChanged = Object.keys(changes).length > 0;
  const problems = problemsOf(draft, model, isNew);
  const problem = (kind: typeof problems[number]) => isAsked && problems.includes(kind);
  const isAzure = profile.adapter === 'azure';
  const isAntigravity = profile.adapter === 'antigravity-cli';
  const usualAddress = usualAddressOf(draft);
  useHasControl('provider', 'adapter', 'name', 'ApiKey', profile.showBaseUrl && 'baseUrl', isAzure && 'azureApiVersion');
  const set = (next: ConnectionDraft) => { setFailed(undefined); setIsSaved(false); onDraft(next); };

  const offered = listed.kind === 'listed' && listed.models.length
    ? (listed.models.some(item => item.supportsTools !== false) ? listed.models.filter(item => item.supportsTools !== false) : listed.models)
    : [];
  const names = offered.length
    ? [...new Set([...(isAntigravity ? ['default'] : []), ...offered.map(({ id }) => id)])]
    : [...profile.defaultModels ?? []];
  const setName = (name: string) => {
    if (name === draft.name) return;
    const chosen = listedModel(listed, name);
    set({
      ...draft,
      name,
      facts: {
        ...draft.facts,
        ...(isAntigravity ? { ...antigravityInputs(name), supportsTools: true } : {}),
        ...(chosen ? factsOfListed(chosen, true) : { passedOnTo: undefined }),
      },
    });
  };

  const connection = connectionOf(model);
  const service = connection.kind === 'key' ? connection.service : keyDestinationName(model);
  const isKeySaved = draft.key === undefined && key.belongsTo === undefined && Boolean(model.ApiKey?.trim());
  const isRefused = isKeySaved && (keyAnswer === 'refused' || (model.keyRefused === true && keyAnswer !== 'works'));
  const isSaid = isKeySaved && !isRefused && !key.isNotUsed && keyAnswer !== undefined;
  useEffect(() => {
    if (keyAnswer !== 'refused' || document.activeElement !== savedNote.current) return;
    form.current?.querySelector<HTMLElement>('[name="ApiKey"]')?.focus();
  }, [keyAnswer, savedNote]);

  const save = async () => {
    setIsAsked(true);
    if (problems.length) return;
    setIsSaving(true);
    setFailed(undefined);
    const refused = await onSave(changes);
    setIsSaving(false);
    if (refused !== undefined) { setFailed(refused); return; }
    setIsAsked(false);
    onDraft(undefined);
    if (isNew) return;
    setIsSaved(true);
    goOnAtNote();
  };
  const giveUp = () => {
    setFailed(undefined);
    setIsAsked(false);
    onDraft(undefined);
    form.current?.querySelector<HTMLElement>('[role="combobox"]')?.focus();
  };

  return (
    <Stack ref={form} component="form" noValidate spacing={2} onSubmit={event => { event.preventDefault(); void save(); }}>
      <Field
        autoFocus={isNew}
        select
        name="provider"
        label={t('aiModels.connection.service')}
        value={profile.id}
        onChange={event => set(withService(draft, model, event.target.value))}
      >
        {SERVICES.flatMap(({ group, profiles }) => [
          <MenuHeading key={`group-${group}`}>{t(`models.providerGroup.${group}`)}</MenuHeading>,
          ...profiles.map(item => <MenuItem key={item.id} value={item.id}>{profileLabel(item, t)}</MenuItem>),
        ])}
      </Field>
      {profile.showBaseUrl && (
        <Field
          name="baseUrl"
          label={t(isAzure ? 'models.modal.azureEndpoint' : 'aiModels.connection.address')}
          value={draft.baseUrl}
          onChange={event => set({ ...draft, baseUrl: event.target.value })}
          error={problem('azureAddress') ? t('models.modal.azureEndpointInvalid') : problem('azureHttps') ? t('models.modal.azureEndpointHttps') : undefined}
          help={t(isAzure ? 'models.modal.azureEndpointHelp'
            : profile.adapter === 'anthropic' ? 'models.modal.anthropicBaseUrlHelp'
              : profile.provider === 'ollama' ? 'models.modal.localBaseUrlHelp' : 'models.modal.baseUrlHelp')}
        />
      )}
      {profile.showBaseUrl && usualAddress && profile !== profileOf(draftOf(model)) && (
        <QuietButton size="small" onClick={() => set({ ...draft, baseUrl: usualAddress })} sx={{ alignSelf: 'flex-start' }}>
          <span style={{ overflowWrap: 'anywhere' }}>{t('aiModels.connection.useUsual', { address: usualAddress })}</span>
        </QuietButton>
      )}
      {isAzure && (
        <Field
          name="azureApiVersion"
          label={t('models.modal.azureApiVersion')}
          value={draft.azureApiVersion}
          onChange={event => set({ ...draft, azureApiVersion: event.target.value })}
          error={problem('azureVersion') ? t('models.modal.azureApiVersionRequired') : undefined}
          help={t('models.modal.azureApiVersionHelp')}
        />
      )}
      <KeyField
        value={key.value}
        error={(problem('key') || (isSharedGone && !key.isOptional)) ? t('aiModels.key.missing') : isRefused ? t('aiModels.key.refused', { service })
          : key.belongsTo && !key.isOptional ? t('models.modal.apiKeyNeededAgain', { place: keyDestinationName(key.belongsTo) }) : undefined}
        help={isSaid ? <span role="status">{t(`aiModels.key.${keyAnswer}`, { service })}</span> : t(key.isNotUsed ? 'aiModels.key.notNeeded'
          : profile.adapter === 'claude-cli' ? 'aiModels.key.claude'
            : profile.adapter === 'codex-cli' ? 'aiModels.key.chatgpt'
              : isAntigravity ? 'aiModels.key.google' : 'aiModels.key.stays')}
        onType={typed => set(withTypedKey(draft, model, typed))}
        onChooseShared={shared => set(withSharedKey(draft, shared))}
      />
      {isAntigravity && !key.value.trim() && <AntigravitySignInPanel status={accountStatus(listed)} onChanged={askAgain} />}
      <Autocomplete
        freeSolo
        options={names}
        filterOptions={(options, state) => {
          const found = matching(options, state);
          const isTyped = found.length === 1 && found[0] === state.inputValue;
          return isTyped ? [] : found;
        }}
        inputValue={draft.name}
        onInputChange={(_event, value, reason) => { if (reason !== 'reset') setName(value); }}
        onChange={(_event, value) => setName(value ?? '')}
        getOptionLabel={option => option}
        renderInput={params => (
          <Field
            {...params}
            name="name"
            label={t(isAzure ? 'models.modal.azureDeployment' : 'aiModels.connection.model')}
            error={problem('name') ? t('aiModels.connection.modelMissing') : undefined}
            help={t(isAzure ? 'models.modal.azureDeploymentHelp'
              : listed.kind === 'loading' ? 'aiModels.connection.modelsLoading'
                : listed.kind === 'failed' ? 'aiModels.connection.modelsFailed' : 'aiModels.connection.modelHelp')}
          />
        )}
        renderOption={({ key: optionKey, ...props }, option) => {
          const description = listedModel(listed, option)?.description;
          return (
            <li key={optionKey} {...props}>
              <Stack sx={{ minWidth: 0 }}>
                <Typography sx={{ overflowWrap: 'anywhere' }}>{option}</Typography>
                {description && <Typography variant="body2" color="textSecondary">{description}</Typography>}
              </Stack>
            </li>
          );
        }}
      />
      {listed.kind === 'failed' || isAntigravity ? (
        <QuietButton size="small" onClick={askAgain} sx={{ alignSelf: 'flex-start' }}>{t('aiModels.connection.loadAgain')}</QuietButton>
      ) : null}
      <Failed reason={failed}>{t('aiModels.notSaved')}</Failed>
      {isNew ? (
        <SheetFooter>
          <MainButton type="submit" loading={isSaving}>{t('common.add')}</MainButton>
        </SheetFooter>
      ) : isChanged ? (
        <Stack direction="row" spacing={1}>
          <MainButton type="submit" loading={isSaving}>{t('common.save')}</MainButton>
          <QuietButton onClick={giveUp}>{t('common.cancel')}</QuietButton>
        </Stack>
      ) : null}
      {isSaved && !isChanged && <Typography ref={savedNote} tabIndex={-1} color="textSecondary" sx={{ alignSelf: 'flex-start' }}>{t('aiModels.connection.saved')}</Typography>}
    </Stack>
  );
}
