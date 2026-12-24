'use client';

import { useState } from 'react';
import { Alert, Autocomplete, ListSubheader, MenuItem, Stack, Typography, createFilterOptions } from '@mui/material';
import AntigravitySignInPanel, { type AntigravityAccountStatus } from '@/frontend/components/models/AntigravitySignInPanel';
import { profileLabel } from '@/frontend/components/models/providerLabel';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { FLEET_MODEL_PROVIDER } from '@/shared/fleetModels';
import type { Model } from '@/shared/types/model';
import type { ModelChanges } from '@/shared/types/model/changes';
import { keyDestinationName } from '@/shared/types/model/keyDestination';
import { groupProviderProfiles } from '@/shared/types/model/providerGroups';
import { PROVIDER_PROFILES } from '@/shared/types/model/provider';
import {
  changesOf, draftOf, keyOf, problemsOf, profileOf, withService, withSharedKey, withTypedKey, type ConnectionDraft,
} from './connectionDraft';
import KeyField from './KeyField';
import { factsOfListed, listedModel, useListedModels, type ListedModels } from './useListedModels';

const SERVICES = groupProviderProfiles(PROVIDER_PROFILES.filter(({ provider }) => provider !== FLEET_MODEL_PROVIDER));

const matching = createFilterOptions<string>();

const accountStatus = (listed: ListedModels): AntigravityAccountStatus => {
  if (listed.kind === 'failed') return { kind: 'failed', error: listed.error };
  return { kind: listed.kind === 'listed' && listed.models.length ? 'signed_in' : 'loading' };
};

/** Service, address, key and model: they only work together, so they are the one part with a Save button. */
export default function ConnectionForm({ model, isNew = false, focusKey = false, onSave }: {
  model: Model;
  isNew?: boolean;
  /** The person came here to enter the key. */
  focusKey?: boolean;
  /** Resolves to what went wrong, in words, or to nothing. */
  onSave: (changes: ModelChanges) => Promise<string | undefined>;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(() => draftOf(model));
  const [isAsked, setIsAsked] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [failed, setFailed] = useState<string>();
  const profile = profileOf(draft);
  const key = keyOf(draft, model);
  const { listed, askAgain } = useListedModels(
    { id: model.id, name: draft.name, provider: draft.provider, adapter: draft.adapter, baseUrl: draft.baseUrl, ApiKey: draft.key ?? (key.belongsTo ? '' : undefined) ?? model.ApiKey },
    { wanted: true, keyIsMissing: !key.value.trim(), keyChosenHere: draft.keyFor !== undefined },
  );
  const changes = changesOf(draft, model);
  const isChanged = Object.keys(changes).length > 0;
  const problems = problemsOf(draft, model, isNew);
  const problem = (kind: typeof problems[number]) => isAsked && problems.includes(kind);
  const isAzure = profile.adapter === 'azure';
  const isAntigravity = profile.adapter === 'antigravity-cli';
  const set = (next: ConnectionDraft) => { setFailed(undefined); setDraft(next); };

  const offered = listed.kind === 'listed' && listed.models.length
    ? (listed.models.some(item => item.supportsTools !== false) ? listed.models.filter(item => item.supportsTools !== false) : listed.models)
    : [];
  const names = offered.length
    ? [...new Set([...(isAntigravity ? ['default'] : []), ...offered.map(({ id }) => id)])]
    : [...profile.defaultModels ?? []];
  const setName = (name: string) => {
    if (name === draft.name) return;
    const chosen = listedModel(listed, name);
    set({ ...draft, name, ...(chosen ? { facts: { ...draft.facts, ...factsOfListed(chosen, true) } } : {}) });
  };

  const save = async () => {
    setIsAsked(true);
    if (problems.length) return;
    setIsSaving(true);
    setFailed(undefined);
    const refused = await onSave(changes);
    setIsSaving(false);
    if (refused !== undefined) { setFailed(refused); return; }
    setIsAsked(false);
    setDraft(({ key: _saved, keyFor: _chosen, facts: _known, ...fields }) => fields);
  };

  return (
    <Stack component="form" noValidate spacing={2} onSubmit={event => { event.preventDefault(); void save(); }}>
      <Field
        select
        name="provider"
        label={t('aiModels.connection.service')}
        help={t('models.modal.usesSdk', { sdk: profile.sdkLabel })}
        value={profile.id}
        onChange={event => set(withService(draft, model, event.target.value))}
      >
        {SERVICES.flatMap(({ group, profiles }) => [
          <ListSubheader key={`group-${group}`}>{t(`models.providerGroup.${group}`)}</ListSubheader>,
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
        autoFocus={focusKey}
        error={problem('key') ? t('aiModels.key.missing')
          : key.belongsTo && !key.isOptional ? t('models.modal.apiKeyNeededAgain', { place: keyDestinationName(key.belongsTo) }) : undefined}
        help={t(key.isNotUsed ? 'aiModels.key.notNeeded'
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
      {failed !== undefined && (
        <Alert severity="error">
          {t('aiModels.notSaved')}
          {failed && <Typography component="div" variant="body2">{failed}</Typography>}
        </Alert>
      )}
      {(isNew || isChanged) && (
        <Stack direction="row" spacing={1}>
          <MainButton type="submit" loading={isSaving}>{t(isNew ? 'aiModels.add.connect' : 'aiModels.connection.save')}</MainButton>
          {!isNew && <QuietButton onClick={() => { set(draftOf(model)); setIsAsked(false); }}>{t('common.cancel')}</QuietButton>}
        </Stack>
      )}
    </Stack>
  );
}
