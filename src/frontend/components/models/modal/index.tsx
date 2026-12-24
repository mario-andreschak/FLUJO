"use client";

import React, { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { createLogger } from '@/utils/logger';
import {
  Dialog,
  DialogContent,
  DialogActions,
  TextField,
  Button,
  Alert,
  Grid,
  Box,
  Typography,
  IconButton,
  Autocomplete,
  CircularProgress,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  ListSubheader,
  Avatar,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { groupProviderProfiles, providerMark, PROVIDER_GROUP_COLORS } from '@/shared/types/model/providerGroups';
import { Link as LinkIcon, Cancel as CancelIcon } from '@mui/icons-material';
import { useStorage } from '@/frontend/contexts/StorageContext';
import PromptBuilder, { PromptBuilderRef } from '@/frontend/components/shared/PromptBuilder';
import { Model } from '@/shared/types';
import { NormalizedModel } from '@/shared/types/model/response';
import { antigravityProblemReply } from '@/shared/types/model/antigravitySignInFlow';
import AntigravitySignInPanel, { type AntigravityAccountStatus } from '@/frontend/components/models/AntigravitySignInPanel';
import {
  ModelProvider,
  ModelAdapter,
  OpenAiReasoningEffortWire,
  PROVIDER_PROFILES,
  getModelConfigurationCapabilities,
  getProviderProfile,
  normalizeReasoningEffortOptions,
  parseReasoningEffortOptionsInput,
  resolveModelAdapter,
  supportsProviderModelDiscovery,
  supportsLocalModelAuth,
  getAntigravityCliModelLabel,
} from '@/shared/types/model/provider';
import { keyDestinationName, sameKeyDestination, type KeyDestination } from '@/shared/types/model/keyDestination';
import { MASKED_API_KEY } from '@/shared/types/constants';
import { isA2AModel, runsElsewhere } from '@/shared/a2aModels';
import { profileLabel } from '../providerLabel';
import { modelService } from '@/frontend/services/model';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { MODEL_LEVEL_LABELS } from '../levelLabels';
import { withListedCapabilities } from '@/shared/types/model/listedCapabilities';
import { useAskFlujoPage } from '@/frontend/contexts/AskFlujoContext';
import type { AskFlujoUiAction } from '@/frontend/types/askFlujo';
import { highlightAskFlujoElement } from '@/frontend/utils/askFlujoActions';
import DialogHeaderActions from '@/frontend/components/shared/DialogHeaderActions';
import AdvancedSection from '@/frontend/components/shared/AdvancedSection';
import { GuidanceField, ReasoningPatternNotice } from './GuidanceField';

const log = createLogger('frontend/components/models/modal');

import { ModelResult } from '@/frontend/services/model';
import { useEditLease } from '@/frontend/hooks/useEditLease';
import { setEditBase, type EditConflict } from '@/frontend/services/sharedItems';
import EditingNotice from '@/frontend/components/shared/sharedEditing/EditingNotice';
import EditConflictDialog from '@/frontend/components/shared/sharedEditing/EditConflictDialog';
import ChangeHistoryDialog from '@/frontend/components/shared/sharedEditing/ChangeHistoryDialog';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import { useInterval, useLater, useTimeout } from '@/frontend/hooks/timing';

const discoveredModelMetadata = (model: NormalizedModel, changed = false): Partial<Model> => ({
  ...(changed || model.contextWindow !== undefined ? { contextWindow: model.contextWindow } : {}),
  ...(changed || model.maxTokens !== undefined ? { maxTokens: model.maxTokens } : {}),
  ...(model.supportsTools !== undefined ? { supportsTools: model.supportsTools } : {}),
  ...(model.supportedParameters !== undefined ? { supportedParameters: model.supportedParameters } : {}),
  ...(model.inputModalities !== undefined ? { inputModalities: model.inputModalities } : {}),
  ...(model.outputModalities !== undefined ? { outputModalities: model.outputModalities } : {}),
  ...(model.visionInputCapability !== undefined ? { visionInputCapability: model.visionInputCapability } : {}),
});

export interface ModelModalProps {
  open: boolean;
  model: Model;  // Never null: edit mode passes the loaded model, add mode an in-memory draft
  onSave: (model: Model & { keyChosenHere?: boolean }) => Promise<ModelResult>;
  onClose: () => void;
  /** Multi-user mode (#575): load the newest models again (after "Load their version" or a restore). */
  onReload?: () => void | Promise<void>;
}

const NEW_MODEL_FORM: Partial<Model> = {
  name: '',
  displayName: '',
  description: '',
  ApiKey: '',
  baseUrl: 'https://api.openai.com/v1',
  provider: 'openai' as ModelProvider,
  adapter: 'openai' as ModelAdapter,
  promptTemplate: '',
  temperature: '0.0',
};

/** The form for `model` as the dialog opens: a bound key stays bound, a stored key is masked. */
function formForModel(open: boolean, model: Model): { form: Partial<Model>; usesGlobalVar: boolean } {
  if (!open) return { form: NEW_MODEL_FORM, usesGlobalVar: false };
  const adapter = resolveModelAdapter(model.provider, model.adapter);
  const form = { ...model, adapter, displayName: model.displayName || model.name };
  if (/\$\{global:[^}]+\}/.test(model.ApiKey || '')) return { form, usesGlobalVar: true };
  return { form: { ...form, ApiKey: model.name && model.ApiKey?.trim() ? MASKED_API_KEY : '' }, usesGlobalVar: false };
}

export const ModelModal = ({ open, model, onSave, onClose, onReload }: ModelModalProps) => {
  const { t } = useI18n();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  const router = useRouter();
  const { globalEnvVars } = useStorage();
  const saved = formForModel(open, model);
  const [formState, setFormState] = useState<Partial<Model>>(saved.form);
  const [effortOptionsText, setEffortOptionsText] = useState<string>(() => (open ? (model.reasoningEffortOptions ?? []).join(', ') : ''));
  // Multi-user mode (#575): "Anna is editing" notes, "someone else saved
  // first", and who changed what. All stay off (no request) while it is off.
  const editLease = useEditLease('model', model.id, open && Boolean(model.name));
  const [editConflict, setEditConflict] = useState<{ conflict: EditConflict; mine: Model } | null>(null);
  const [conflictBusy, setConflictBusy] = useState(false);
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [changeHistoryOpen, setChangeHistoryOpen] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [info, setInfo] = useState<string | null>(null);
  const [isApiKeyBound, setIsApiKeyBound] = useState(saved.usesGlobalVar);
  // A stored key stays with the address and provider it was saved or chosen for; a typed key goes where the form says.
  const [chosenKeyFor, setChosenKeyFor] = useState<KeyDestination | null>(null);
  const storedKeyFor = chosenKeyFor ?? (formState.ApiKey && formState.ApiKey === saved.form.ApiKey ? model : null);
  const keyNeededAgain = storedKeyFor !== null && !sameKeyDestination(storedKeyFor, formState);
  const usesGlobalVar = isApiKeyBound && !keyNeededAgain;
  const usableKey = keyNeededAgain ? '' : formState.ApiKey ?? '';
  const [showBindModal, setShowBindModal] = useState(false);
  const [openRouterModels, setOpenRouterModels] = useState<NormalizedModel[]>([]);
  const [isLoadingModels, setIsLoadingModels] = useState(false);
  const [catalogUnavailable, setCatalogUnavailable] = useState(false);
  /** Why the Antigravity list did not load; FLUJO's reason tells "not signed in" from other failures. */
  const [catalogError, setCatalogError] = useState<unknown>();
  const promptBuilderRef = useRef<PromptBuilderRef>(null);
  const discoveryRequestIdRef = useRef(0);
  const currentProfile = getProviderProfile(formState.provider, formState.adapter);
  const elsewhere = runsElsewhere(model);
  // Ollama ignores keys; like the guided setup, an empty key is stored as the placeholder "ollama".
  const keylessProvider = currentProfile.provider === 'ollama';
  const apiKeyOptional = keylessProvider || supportsLocalModelAuth(currentProfile.adapter);
  const asksForKeyAgain = keyNeededAgain && !apiKeyOptional;
  /** A saved model may be saved again without a key, so that a new address is kept while the key is looked up. */
  const keyMayBeMissing = apiKeyOptional || keyNeededAgain || Boolean(model.name && !model.ApiKey?.trim());
  const canDiscoverProviderModels =
    supportsProviderModelDiscovery(currentProfile, formState.baseUrl);
  const discoveryCredential = usableKey === MASKED_API_KEY || (!usableKey && currentProfile.id !== 'antigravity-cli')
    ? undefined
    : usableKey;
  const hasDiscoveryCredential =
    currentProfile.id !== 'gemini-native' ||
    Boolean(discoveryCredential) ||
    Boolean(model.name && !keyNeededAgain);

  const askEditableFields = useMemo(() => [
    'displayName',
    'name',
    'description',
    'baseUrl',
    'azureApiVersion',
    'promptTemplate',
    'temperature',
    'reasoningEffort',
    'thinkingLevel',
    'thinkingBudget',
    'serviceTier',
    'contextWindow',
    'maxTurns',
    'maxTokens',
  ] as const, []);

  const highlightLater = useLater();
  const highlightModelField = useCallback((field: string) => {
    const root = [...document.querySelectorAll('[data-ask-flujo-model-id]')]
      .find(element => element.getAttribute('data-ask-flujo-model-id') === model.id) ?? null;
    const named = root
      ? [...root.querySelectorAll('[name]')].find(element => element.getAttribute('name') === field) ?? null
      : null;
    const target = named?.closest('.MuiFormControl-root') ?? root;
    return highlightAskFlujoElement(target);
  }, [model.id]);

  const handleAskFlujoAction = useCallback((action: AskFlujoUiAction) => {
    if (action.target.kind !== 'model-field' || !action.target.field) {
      return { success: false, message: 'That model UI target is not supported.' };
    }
    const field = action.target.field;
    if (!askEditableFields.includes(field as typeof askEditableFields[number])) {
      return { success: false, message: `The model field "${field}" is read-only for Ask FLUJO.` };
    }
    if (action.type === 'highlight') {
      const highlighted = highlightModelField(field);
      return {
        success: highlighted,
        message: highlighted ? `Highlighted ${field}.` : `Could not find ${field} on screen.`,
      };
    }
    const numericFields = new Set(['thinkingBudget', 'contextWindow', 'maxTurns', 'maxTokens']);
    if (numericFields.has(field)) {
      if (typeof action.value !== 'number' || !Number.isFinite(action.value)) {
        return { success: false, message: `${field} must be a finite number.` };
      }
    } else if (typeof action.value !== 'string') {
      return { success: false, message: `${field} must be text.` };
    }
    setFormState(current => ({ ...current, [field]: action.value }));
    // The field shows its new value on the next frame; highlight it then.
    highlightLater(() => highlightModelField(field), 'frame');
    return { success: true, message: `Updated ${field} in the unsaved form. Review it, then Save.` };
  }, [askEditableFields, highlightLater, highlightModelField]);

  useAskFlujoPage({
    scopeId: `model:${model.id}`,
    pageType: 'model',
    route: '/models',
    title: formState.displayName || model.displayName || model.name || 'Model',
    identifiers: { modelId: model.id },
    data: {
      model: {
        ...formState,
        id: model.id,
        ApiKey: formState.ApiKey ? '[REDACTED]' : '',
      },
      saved: false,
    },
    capabilities: {
      highlightTargets: askEditableFields.map(field => ({ kind: 'model-field', field })),
      editableTargets: askEditableFields.map(field => ({ kind: 'model-field', field })),
      notes: [
        'This is the live, unsaved model form.',
        'API keys are never included in Ask FLUJO context and cannot be edited by Ask FLUJO.',
      ],
    },
  }, handleAskFlujoAction, 100);

  const fetchModels = useCallback(async (
    baseUrl: string,
    searchTerm?: string,
    profileId: string = currentProfile.id,
    apiKeyForFetch?: string,
  ) => {
    const requestId = ++discoveryRequestIdRef.current;
    log.debug("fetchModels called", {
      baseUrl,
      profileId,
      searchTerm: searchTerm ? `"${searchTerm}"` : 'none',
      apiKey: apiKeyForFetch ? "present" : "not present",
    });
    setIsLoadingModels(true);
    setCatalogError(undefined);
    setErrors({});
    try {
      // Pass the current key directly so unsaved models can discover without
      // persisting plaintext. A masked existing key remains undefined and is
      // resolved from the stored model on the backend.
      const fetchedModels = await modelService.fetchProviderModels(
        baseUrl,
        model.id,
        searchTerm,
        apiKeyForFetch,
        profileId,
        false,
        chosenKeyFor !== null,
      );
      if (requestId !== discoveryRequestIdRef.current) return;
      log.debug("Models fetched successfully", {
        count: fetchedModels?.length,
        searchTerm: searchTerm ? `"${searchTerm}"` : 'none',
      });

      if (Array.isArray(fetchedModels)) {
        setCatalogUnavailable(fetchedModels.length === 0);
        setOpenRouterModels(fetchedModels);
        // Editing an existing model should discover metadata too; requiring the
        // user to re-select the already-exact technical name would not be
        // automatic. Resolve against current state so typing during discovery
        // cannot apply metadata for a superseded technical name.
        setFormState(prev => {
          const exactModel = fetchedModels.find(candidate => candidate.id === prev.name);
          return exactModel ? {
            ...prev,
            ...discoveredModelMetadata(exactModel),
          } : prev;
        });
        log.info("Models set in state", {
          count: fetchedModels.length,
          searchTerm: searchTerm ? `"${searchTerm}"` : 'none',
        });
      } else {
        log.warn("Unexpected API response format", { models: fetchedModels });
        setOpenRouterModels([]);
      }
    } catch (error) {
      if (requestId !== discoveryRequestIdRef.current) return;
      log.warn("Error fetching models", { baseUrl, searchTerm, error });
      setCatalogUnavailable(true);
      setCatalogError(error);
      setOpenRouterModels([]);
    } finally {
      if (requestId === discoveryRequestIdRef.current) {
        setIsLoadingModels(false);
      }
    }
  }, [chosenKeyFor, currentProfile.id, model.id]);

  // Opening or closing the modal, or a new discovery identity, clears provider
  // results and invalidates any response still in flight (in the commit, before
  // a late response could land). Native profiles participate without exposing a base URL.
  const discoveryIdentity = JSON.stringify([
    open,
    formState.baseUrl ?? null,
    discoveryCredential ?? null,
    currentProfile.id,
    canDiscoverProviderModels,
  ]);
  useResetOnChange(discoveryIdentity, () => {
    setIsLoadingModels(false);
    setOpenRouterModels([]);
    setCatalogUnavailable(false);
    setCatalogError(undefined);
  });
  useLayoutEffect(() => {
    discoveryRequestIdRef.current += 1;
    if (canDiscoverProviderModels) {
      log.debug('Provider discovery identity changed', {
        baseUrl: formState.baseUrl,
        profileId: currentProfile.id,
      });
    }
  }, [discoveryIdentity]);

  // Load the complete catalogue once per modal/profile/endpoint/credential
  // identity. Typing filters the in-memory list locally and does not create a
  // provider request per keystroke.
  useTimeout(() => {
    log.debug('Automatic provider discovery triggered', {
      baseUrl: formState.baseUrl,
      profileId: currentProfile.id,
    });
    fetchModels(
      formState.baseUrl ?? '',
      undefined,
      currentProfile.id,
      discoveryCredential,
    );
  }, open && canDiscoverProviderModels && hasDiscoveryCredential ? 100 : null, `${discoveryIdentity}:${model.id}`);

  // Refresh the Codex catalogue while the editor is open, to pick up
  // account/catalogue changes and a completed background CLI update.
  // Antigravity loads once on open and on "Reload models": every load starts
  // the CLI on the person's Google sign-in, which must never run on a timer.
  useInterval(
    () => fetchModels('', undefined, currentProfile.id, discoveryCredential),
    open && currentProfile.id === 'codex' ? 60_000 : null,
  );
  const reloadAntigravityModels = () => void fetchModels('', undefined, currentProfile.id, discoveryCredential);
  // Without a key the model runs on the Google sign-in of Antigravity on the
  // computer running FLUJO; its model list says whether that sign-in works.
  const usesAccountSignIn = currentProfile.adapter === 'antigravity-cli' && !usableKey.trim();
  const accountStatus: AntigravityAccountStatus = isLoadingModels ? { kind: 'loading' }
    : catalogUnavailable ? { kind: 'failed', error: catalogError }
      : openRouterModels.length ? { kind: 'signed_in' } : { kind: 'loading' };

  // Reset form when modal opens/closes or model changes
  const resetForm = () => {
    setFormState(saved.form);
    setEffortOptionsText(open ? (model.reasoningEffortOptions ?? []).join(', ') : '');
    setIsApiKeyBound(saved.usesGlobalVar);
    setChosenKeyFor(null);
    setErrors({});
    setInfo(null);
  };
  useResetOnChange(open, resetForm);
  useResetOnChange(model, resetForm);

  // Note: the API key is intentionally NOT persisted as the user types. It is sent directly
  // to the provider-fetch endpoint for listing models, and only saved (encrypted) when the
  // user clicks Save. This avoids writing a half-configured model + plaintext key to disk.

  // The provider/SDK is now chosen explicitly via the Provider dropdown (no
  // longer inferred from the base URL). The currently-selected profile is
  // derived from the stored provider + adapter.
  // A Creativity value this connection already saved (a draft has no name yet).
  const savedCreativity = model.name ? String(model.temperature ?? '').trim() : '';
  const listedModel = openRouterModels.find(candidate => candidate.id === formState.name);
  const configurationCapabilities = withListedCapabilities(
    getModelConfigurationCapabilities(
      formState.provider,
      formState.adapter,
      formState.name,
      formState.reasoningEffortOptions,
    ),
    currentProfile.adapter,
    listedModel,
  );
  // Models the provider reports as unable to call tools are listed only when
  // the provider offers nothing else.
  const visibleProviderModels = useMemo(() => {
    const toolCapable = openRouterModels.filter(candidate => candidate.supportsTools !== false);
    return toolCapable.length > 0 ? toolCapable : openRouterModels;
  }, [openRouterModels]);

  // Apply a provider profile: pins the vendor (provider) and SDK (adapter) and
  // prefills its base URL. A blank native-SDK URL delegates to the SDK default.
  const handleSelectProfile = (profileId: string) => {
    const profile = PROVIDER_PROFILES.find(p => p.id === profileId);
    if (!profile) return;
    setFormState(prev => {
      const previousAdapter = resolveModelAdapter(prev.provider, prev.adapter);
      const leavesAntigravityCli = previousAdapter === 'antigravity-cli' && profile.adapter !== 'antigravity-cli';
      return {
        ...prev,
        provider: profile.provider,
        adapter: profile.adapter,
        baseUrl: profile.baseUrl,
        azureApiVersion: profile.defaultApiVersion ?? '',
        ...(leavesAntigravityCli ? {
          // Remove only the restrictions imposed by the CLI profile. Other
          // provider changes retain discovered or explicitly saved metadata.
          inputModalities: prev.inputModalities?.length === 1 && prev.inputModalities[0] === 'text'
            ? undefined : prev.inputModalities,
          visionInputCapability: prev.visionInputCapability === 'unsupported'
            ? undefined : prev.visionInputCapability,
        } : {}),
        ...(profile.adapter === 'antigravity-cli'
          ? { inputModalities: ['text'], visionInputCapability: 'unsupported' as const, supportsTools: true }
          : {}),
      };
    });
    setErrors(prev => ({ ...prev, baseUrl: '' }));
  };

  const handleChange = (field: keyof Model, value: string) => {
    setFormState(prev => ({ ...prev, [field]: value }));
    setErrors(prev => ({ ...prev, [field]: '' }));
  };

  const handleKeyTyped = (value: string) => {
    const backToSavedKey = !value && !sameKeyDestination(model, formState);
    setIsApiKeyBound(backToSavedKey && saved.usesGlobalVar);
    setChosenKeyFor(null);
    handleChange('ApiKey', backToSavedKey ? saved.form.ApiKey ?? '' : value);
  };

  const handleBindApiKey = () => {
    setShowBindModal(true);
  };

  const handleSelectGlobalVar = (globalVarKey: string) => {
    setIsApiKeyBound(true);
    setChosenKeyFor({ provider: formState.provider, adapter: formState.adapter, baseUrl: formState.baseUrl });
    setFormState(prev => ({ 
      ...prev, 
      ApiKey: `\${global:${globalVarKey}}`
    }));
    setShowBindModal(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingRef.current) return;
    const newErrors: Record<string, string> = {};

    // Validation
    if (!formState.name?.trim()) {
      newErrors.name = t('models.modal.nameRequired');
    }
    if (!formState.displayName?.trim()) {
      newErrors.displayName = t('models.modal.displayNameRequired');
    }
    if (currentProfile.adapter === 'azure') {
      const endpoint = formState.baseUrl?.trim();
      if (!endpoint) {
        newErrors.baseUrl = t('models.modal.azureEndpointRequired');
      } else {
        try {
          if (new URL(endpoint).protocol !== 'https:') {
            newErrors.baseUrl = t('models.modal.azureEndpointHttps');
          }
        } catch {
          newErrors.baseUrl = t('models.modal.azureEndpointInvalid');
        }
      }
      if (!formState.azureApiVersion?.trim()) {
        newErrors.azureApiVersion = t('models.modal.azureApiVersionRequired');
      }
    }
    if (configurationCapabilities.creativity && formState.temperature?.trim()) {
      const creativity = Number(formState.temperature);
      if (
        !Number.isFinite(creativity) ||
        creativity < configurationCapabilities.creativity.min ||
        creativity > configurationCapabilities.creativity.max
      ) {
        newErrors.temperature = t('models.modal.creativityRange', {
          min: configurationCapabilities.creativity.min,
          max: configurationCapabilities.creativity.max,
        });
      }
    }
    if (configurationCapabilities.customEffortConfig && formState.reasoningEffortOptions?.length) {
      const checkedOptions = normalizeReasoningEffortOptions(formState.reasoningEffortOptions);
      if (!checkedOptions.ok) {
        newErrors.reasoningEffortOptions = checkedOptions.error;
      }
    }
    // Local-auth CLI profiles can use the login on the host running FLUJO.
    if (!usableKey.trim() && !keyMayBeMissing) {
      newErrors.ApiKey = t('models.modal.apiKeyRequired');
    }

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      return;
    }

    savingRef.current = true;
    setSaving(true);
    try {
      // The frontend never holds the real key. When it wasn't edited this session,
      // formState.ApiKey is the masked placeholder, which the backend interprets as
      // "keep the existing key". A "${global:VAR}" binding or a freshly typed key is sent
      // through as-is. Encryption happens on the backend.
      const submitted = {
        id: model.id,
        name: formState.name!,
        displayName: formState.displayName!,
        description: formState.description,
        ApiKey: keylessProvider && !usableKey.trim() ? 'ollama' : usableKey,
        ...(usesGlobalVar && chosenKeyFor ? { keyChosenHere: true } : {}),
        baseUrl: formState.baseUrl,
        azureApiVersion: currentProfile.adapter === 'azure' ? formState.azureApiVersion : '',
        provider: formState.provider!,
        adapter: resolveModelAdapter(formState.provider, formState.adapter),
        promptTemplate: formState.promptTemplate,
        temperature: configurationCapabilities.creativity
          ? formState.temperature
          : configurationCapabilities.keepsUnusedCreativity && savedCreativity
            ? savedCreativity
            : undefined,
        reasoningEffort: configurationCapabilities.effortLevels?.includes(formState.reasoningEffort!)
          ? formState.reasoningEffort
          : undefined,
        reasoningEffortOptions: configurationCapabilities.customEffortConfig
          ? formState.reasoningEffortOptions
          : undefined,
        reasoningEffortWire: configurationCapabilities.customEffortConfig && formState.reasoningEffortWire
          ? formState.reasoningEffortWire
          : undefined,
        thinkingLevel: configurationCapabilities.thinkingLevels?.includes(formState.thinkingLevel!)
          ? formState.thinkingLevel
          : undefined,
        thinkingBudget: configurationCapabilities.thinkingBudget
          ? formState.thinkingBudget
          : undefined,
        serviceTier: configurationCapabilities.priority
          ? (formState.serviceTier || 'default')
          : undefined,
        contextWindow: formState.contextWindow,
        supportsTools: formState.supportsTools,
        supportedParameters: formState.supportedParameters,
        inputModalities: formState.inputModalities,
        outputModalities: formState.outputModalities,
        visionInputCapability: formState.visionInputCapability ?? (
          Array.isArray(formState.inputModalities)
            ? (formState.inputModalities.some((value) => /^(?:image|vision)$/i.test(value)) ? 'supported' : 'unsupported')
            : 'unknown'
        ),
        maxTurns: formState.maxTurns,
        maxTokens: configurationCapabilities.maxOutputTokens ? formState.maxTokens : undefined,
        guidance: formState.guidance ?? 'automatic',
        reasoningSchema: formState.reasoningSchema,
      } as Model & { keyChosenHere?: boolean };
      const result: ModelResult = await onSave(submitted);

      if (!result.success && result.conflict) {
        setEditConflict({ conflict: result.conflict, mine: submitted });
      } else if (result.success) {
        router.refresh();
      } else {
        setErrors({
          submit: result.error || t('models.saveFailed')
        });
      }
    } catch (error: unknown) {
      log.error('Failed to save model', { error });
      setErrors({
        submit: error instanceof Error ? error.message : t('models.saveFailed'),
      });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const saveMineAnyway = async () => {
    const pending = editConflict;
    if (!pending) return;
    setConflictBusy(true);
    // Start from their version on purpose; it stays in the change history.
    setEditBase('model', model.id, pending.conflict.currentRevision);
    const result = await onSave(pending.mine);
    setConflictBusy(false);
    if (!result.success && result.conflict) {
      setEditConflict({ conflict: result.conflict, mine: pending.mine });
      return;
    }
    setEditConflict(null);
    if (result.success) router.refresh();
    else setErrors({ submit: result.error || t('models.saveFailed') });
  };

  const loadTheirModel = async () => {
    const pending = editConflict;
    setEditConflict(null);
    if (pending) setEditBase('model', model.id, pending.conflict.currentRevision);
    if (onReload) await onReload();
    else onClose();
  };

  const levelLabel = (level: string) => MODEL_LEVEL_LABELS[level] ? t(MODEL_LEVEL_LABELS[level]) : level;

  return (
    <Dialog 
      open={open} 
      onClose={onClose} 
      maxWidth="xl" 
      fullWidth
      fullScreen={isMobile}
      data-ask-flujo-model-id={model.id}
      slotProps={{ paper: {
        sx: {
          width: isMobile ? '100%' : '95vw',
          height: isMobile ? '100dvh' : '90vh',
          maxWidth: isMobile ? '100%' : '95vw',
          maxHeight: isMobile ? '100dvh' : '90vh',
        }
      } }}
    >
      <form
        onSubmit={handleSubmit}
        style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}
      >
        <DialogHeaderActions
          title={model.name ? t('models.modal.editTitle') : t('models.modal.createTitle')}
          onClose={onClose}
        />
        <DialogContent
          sx={{
            display: 'flex',
            flex: 1,
            flexDirection: 'column',
            minHeight: 0,
            overflowY: { xs: 'auto', md: 'hidden' },
            px: { xs: 2, sm: 3 },
          }}
        >
          {errors.submit && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {errors.submit}
            </Alert>
          )}
          {editLease.others.length > 0 && (
            <Box sx={{ mb: 2 }}>
              <EditingNotice others={editLease.others} />
            </Box>
          )}
          {info && (
            <Alert severity="info" sx={{ mb: 2 }}>
              {info}
            </Alert>
          )}
          
          <Grid container spacing={2} sx={{ flexGrow: 1, minHeight: { md: 0 } }}>
            {/* Left Column - Model Configuration */}
            <Grid size={{ xs: 12, md: 6 }} sx={{ height: { xs: 'auto', md: '100%' }, minWidth: 0 }}>
              <Box
                sx={{
                  display: 'flex',
                  flexDirection: 'column',
                  height: { xs: 'auto', md: '100%' },
                  pr: { xs: 0, md: 2 },
                  overflowY: { xs: 'visible', md: 'auto' },
                }}
              >
                <Typography variant="h6" gutterBottom>
                  {t('models.modal.connectionDetails')}
                </Typography>
                
                <TextField
                  name="displayName"
                  autoFocus
                  margin="dense"
                  label={t('models.modal.displayName')}
                  fullWidth
                  required
                  value={formState.displayName || ''}
                  onChange={(e) => handleChange('displayName', e.target.value)}
                  error={!!errors.displayName}
                  helperText={errors.displayName || t('models.modal.displayNameHelp')}
                />

                <FormControl fullWidth margin="dense">
                  <InputLabel id="provider-profile-label">{t('models.modal.provider')}</InputLabel>
                  <Select
                    name="provider"
                    labelId="provider-profile-label"
                    label={t('models.modal.provider')}
                    value={currentProfile.id}
                    disabled={elsewhere}
                    onChange={(e) => handleSelectProfile(e.target.value)}
                  >
                    {/* Grouped by vendor with a mark per provider (#1278). */}
                    {groupProviderProfiles(PROVIDER_PROFILES.filter(profile => elsewhere ? profile.id === currentProfile.id : !runsElsewhere({ provider: profile.provider, id: '' }))).flatMap(({ group, profiles }) => [
                      <ListSubheader key={`group-${group}`} sx={{ lineHeight: 2.4, fontWeight: 700 }}>
                        {t(`models.providerGroup.${group}`)}
                      </ListSubheader>,
                      ...profiles.map(profile => (
                        <MenuItem key={profile.id} value={profile.id} sx={{ gap: 1.25 }}>
                          <Avatar
                            aria-hidden
                            sx={{ width: 24, height: 24, fontSize: '0.65rem', fontWeight: 800, bgcolor: PROVIDER_GROUP_COLORS[group] }}
                          >
                            {providerMark(profileLabel(profile, t))}
                          </Avatar>
                          {profileLabel(profile, t)}
                        </MenuItem>
                      )),
                    ])}
                  </Select>
                </FormControl>

                {elsewhere ? (
                  <Alert severity="info" sx={{ mt: 1, mb: 1 }}>{t(isA2AModel(model) ? 'models.outside.modalInfo' : 'models.fleet.modalInfo')}</Alert>
                ) : (
                <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, mb: 1, display: 'block' }}>
                  {t('models.modal.usesSdk', { sdk: currentProfile.sdkLabel })}
                  {currentProfile.adapter === 'claude-cli'
                    ? ` ${t('models.modal.claudeAuthHelp')}`
                    : currentProfile.adapter === 'codex-cli'
                      ? ` ${t('models.modal.codexAuthHelp')}`
                      : currentProfile.adapter === 'antigravity-cli'
                        ? ` ${t('models.modal.antigravityCliAuthHelp')}`
                        : ''}
                </Typography>
                )}

                {currentProfile.showBaseUrl && (
                  <TextField
                    name="baseUrl"
                    margin="dense"
                    label={currentProfile.adapter === 'azure'
                      ? t('models.modal.azureEndpoint')
                      : t('models.card.baseUrl')}
                    fullWidth
                    required={currentProfile.adapter === 'azure'}
                    value={formState.baseUrl || ''}
                    onChange={(e) => handleChange('baseUrl', e.target.value)}
                    error={!!errors.baseUrl}
                    helperText={errors.baseUrl || (currentProfile.adapter === 'azure'
                      ? t('models.modal.azureEndpointHelp')
                      : currentProfile.adapter === 'anthropic'
                        ? t('models.modal.anthropicBaseUrlHelp')
                        : keylessProvider
                          ? t('models.modal.localBaseUrlHelp')
                          : t('models.modal.baseUrlHelp'))}
                  />
                )}

                {currentProfile.adapter === 'azure' && (
                  <TextField
                    name="azureApiVersion"
                    margin="dense"
                    label={t('models.modal.azureApiVersion')}
                    fullWidth
                    required
                    value={formState.azureApiVersion || ''}
                    onChange={(e) => handleChange('azureApiVersion', e.target.value)}
                    error={!!errors.azureApiVersion}
                    helperText={errors.azureApiVersion || t('models.modal.azureApiVersionHelp')}
                  />
                )}

                {!elsewhere && <Box sx={{ position: 'relative', mt: 1, mb: 1 }}>
                  <TextField
                    name="ApiKey"
                    margin="dense"
                    label={t('models.modal.apiKey')}
                    fullWidth
                    required={!usesGlobalVar && !keyMayBeMissing}
                    type={usesGlobalVar ? "text" : "password"}
                    value={usableKey}
                    onChange={(e) => handleKeyTyped(e.target.value)}
                    error={!!errors.ApiKey}
                    color={asksForKeyAgain ? 'warning' : undefined}
                    focused={asksForKeyAgain || undefined}
                    helperText={errors.ApiKey || (asksForKeyAgain
                      ? t('models.modal.apiKeyNeededAgain', { place: keyDestinationName(storedKeyFor) })
                      : currentProfile.adapter === 'codex-cli'
                        ? t('models.modal.apiKeyOptionalCodex')
                        : currentProfile.adapter === 'antigravity-cli'
                          ? t('models.modal.apiKeyOptionalAntigravityCli')
                          : keylessProvider
                            ? t('models.modal.apiKeyOptionalOllama')
                            : t('models.modal.apiKeyRequiredProvider'))}
                    slotProps={{ input: {
                      readOnly: usesGlobalVar,
                      endAdornment: (
                        <Box sx={{ display: 'flex', alignItems: 'center' }}>
                          {usesGlobalVar ? (
                            <IconButton
                              onClick={() => handleKeyTyped('')}
                              size="small"
                              title={t('models.modal.unbindGlobal')}
                            >
                              <CancelIcon />
                            </IconButton>
                          ) : (
                            <IconButton
                              onClick={handleBindApiKey}
                              size="small"
                              title={t('models.modal.bindGlobal')}
                            >
                              <LinkIcon />
                            </IconButton>
                          )}
                        </Box>
                      ),
                    } }}
                  />
                </Box>}

                {currentProfile.adapter === 'antigravity-cli' && (
                  <Box sx={{ my: 1 }}>
                    {usesAccountSignIn ? (
                      <AntigravitySignInPanel status={accountStatus} onChanged={reloadAntigravityModels} />
                    ) : (
                      <Alert severity={catalogUnavailable ? 'warning' : 'info'}>
                        {isLoadingModels ? t('models.modal.antigravityCli.loading')
                          : catalogUnavailable ? antigravityProblemReply(catalogError)?.message ?? t('models.modal.antigravityCli.unavailable')
                            : t('models.modal.antigravityCli.catalogHelp')}
                      </Alert>
                    )}
                    <Button disabled={isLoadingModels} onClick={reloadAntigravityModels}>
                      {t('models.modal.antigravityCli.refresh')}
                    </Button>
                  </Box>
                )}
                <Autocomplete
                  freeSolo
                  disabled={elsewhere}
                  loading={isLoadingModels}
                  options={
                    canDiscoverProviderModels && visibleProviderModels.length > 0
                      ? [...new Set([...(currentProfile.adapter === 'antigravity-cli' ? ['default'] : []), ...visibleProviderModels.map(model => model.id)])]
                      : (currentProfile.defaultModels ?? [])
                  }
                  groupBy={currentProfile.adapter === 'antigravity-cli'
                    ? option => option === 'default' ? t('models.modal.antigravityCli.defaultGroup')
                      : option.startsWith('gemini-') ? 'Gemini'
                        : option.startsWith('claude-') ? 'Claude'
                          : option.startsWith('gpt-oss-') ? 'GPT-OSS' : t('models.modal.antigravityCli.otherGroup')
                    : undefined}
                  value={formState.name || ''}
                  onChange={(_, newValue) => {
                    const selected = openRouterModels.find(candidate => candidate.id === newValue);
                    setFormState(prev => ({
                      ...prev,
                      name: newValue || '',
                      ...(selected ? {
                        description: selected.description ?? prev.description,
                        ...discoveredModelMetadata(selected, true),
                      } : {}),
                    }));
                    setErrors(prev => ({ ...prev, name: '' }));
                  }}
                  onInputChange={(_, newValue) => {
                    // Provider results are fetched once and filtered locally.
                    // freeSolo deliberately preserves arbitrary manual model IDs.
                    // MUI does not emit onChange when a typed value already
                    // equals the chosen option. Apply its limits here too.
                    setFormState(prev => {
                      if (prev.name === newValue) return prev;
                      const selected = openRouterModels.find(candidate => candidate.id === newValue);
                      // Catalogue selection replaces its limits, including
                      // unknown ceilings. Manual IDs retain explicit overrides.
                      return { ...prev, name: newValue,
                        ...(selected ? discoveredModelMetadata(selected, true) : {}) };
                    });
                    setErrors(prev => ({ ...prev, name: '' }));
                  }}
                  filterOptions={(options, state) => {
                    const inputValue = state.inputValue.toLowerCase();
                    
                    // If no input, return all options
                    if (!inputValue) return options;
                    
                    // Simple fuzzy search implementation
                    return options.filter(option => {
                      const optionLower = option.toLowerCase();
                      
                      // Exact match or substring match gets highest priority
                      if (optionLower.includes(inputValue)) return true;
                      
                      // Fuzzy match - check if characters appear in sequence
                      let optionIndex = 0;
                      let inputIndex = 0;
                      
                      while (optionIndex < optionLower.length && inputIndex < inputValue.length) {
                        if (optionLower[optionIndex] === inputValue[inputIndex]) {
                          inputIndex++;
                        }
                        optionIndex++;
                      }
                      
                      // If we matched all characters in the input, it's a fuzzy match
                      return inputIndex === inputValue.length;
                    });
                  }}
                  slotProps={{ listbox: {
                    style: {
                      maxHeight: '300px',
                      overflow: 'auto'
                    }
                  } }}
                  renderInput={(params) => (
                    <TextField
                      {...params}
                      margin="dense"
                      label={currentProfile.adapter === 'azure'
                        ? t('models.modal.azureDeployment')
                        : t('models.modal.technicalName')}
                      required
                      error={!!errors.name}
                      helperText={errors.name || (currentProfile.adapter === 'azure'
                        ? t('models.modal.azureDeploymentHelp')
                        : currentProfile.adapter === 'antigravity-cli'
                          ? t('models.modal.antigravityCli.modelHelp')
                          : t('models.modal.technicalNameHelp'))}
                      slotProps={{ ...params.slotProps, input: {
                        ...params.slotProps.input,
                        endAdornment: (
                          <>
                            {isLoadingModels ? <CircularProgress color="inherit" size={20} /> : null}
                            {params.slotProps.input.endAdornment}
                          </>
                        ),
                      } }}
                    />
                  )}
                  renderOption={(props, option) => {
                    const model = openRouterModels.find(m => m.id === option);
                    // Extract key from props to avoid React warning about spreading key prop
                    const { key, ...otherProps } = props;
                    return (
                      <li key={key} {...otherProps} style={{ borderBottom: '1px solid rgba(0,0,0,0.1)', padding: '8px 16px' }}>
                        <Box>
                          <Typography variant="body1" sx={{ fontWeight: "bold" }}>{currentProfile.adapter === 'antigravity-cli' ? model?.name ?? getAntigravityCliModelLabel(option) : option}</Typography>
                          {currentProfile.adapter === 'antigravity-cli' && <Typography variant="caption" color="text.secondary">{option}</Typography>}
                          {model?.description && (
                            <Typography variant="body2" color="text.secondary" sx={{ fontSize: '0.75rem' }}>
                              {model.description}
                            </Typography>
                          )}
                        </Box>
                      </li>
                    );
                  }}
                  noOptionsText={t('models.modal.noMatches')}
                  loadingText={t('models.modal.loadingModels')}
                />

                <AdvancedSection id="model-form" forceOpen={!!errors.temperature} sx={{ mt: 1 }}>
                  <TextField
                    name="description"
                    margin="dense"
                    label={t('models.modal.description')}
                    fullWidth
                    multiline
                    rows={3}
                    value={formState.description || ''}
                    onChange={(e) => handleChange('description', e.target.value)}
                  />

                  {configurationCapabilities.creativity && (
                    <TextField
                      name="temperature"
                      margin="dense"
                      label={t('models.modal.creativity')}
                      fullWidth
                      type="number"
                      value={formState.temperature ?? ''}
                      onChange={(e) => handleChange('temperature', e.target.value)}
                      error={!!errors.temperature}
                      slotProps={{ htmlInput: configurationCapabilities.creativity }}
                      helperText={errors.temperature || t('models.modal.creativityHelp', {
                        min: configurationCapabilities.creativity.min,
                        max: configurationCapabilities.creativity.max,
                      })}
                    />
                  )}

                  {configurationCapabilities.keepsUnusedCreativity && savedCreativity && (
                    <Alert severity="info" sx={{ mt: 1 }}>
                      {t('models.modal.creativityUnusedForClaude', { value: savedCreativity })}
                    </Alert>
                  )}

                  {configurationCapabilities.effortLevels && (
                    <FormControl fullWidth margin="dense">
                      <InputLabel id="reasoning-effort-label">{t('models.modal.effort')}</InputLabel>
                      <Select
                        name="reasoningEffort"
                        labelId="reasoning-effort-label"
                        label={t('models.modal.effort')}
                        value={
                          formState.reasoningEffort && configurationCapabilities.effortLevels.includes(formState.reasoningEffort)
                            ? formState.reasoningEffort
                            : ''
                        }
                        onChange={(e) => setFormState(prev => ({
                          ...prev,
                          reasoningEffort: e.target.value
                            ? e.target.value as Model['reasoningEffort']
                            : undefined,
                        }))}
                      >
                        <MenuItem value=""><em>{t('models.modal.providerDefault')}</em></MenuItem>
                        {configurationCapabilities.effortLevels.map(level => (
                          <MenuItem key={level} value={level}>
                            {levelLabel(level)}
                          </MenuItem>
                        ))}
                      </Select>
                      <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, ml: 1.75 }}>
                        {t('models.modal.effortHelp')}
                      </Typography>
                    </FormControl>
                  )}

                  {configurationCapabilities.customEffortConfig && (
                    <>
                      <TextField
                        fullWidth
                        margin="dense"
                        name="reasoningEffortOptions"
                        label={t('models.modal.reasoningEffortOptions')}
                        placeholder="off, low, high, xhigh"
                        value={effortOptionsText}
                        error={(() => {
                          const parsed = parseReasoningEffortOptionsInput(effortOptionsText);
                          return parsed.length > 0 && !normalizeReasoningEffortOptions(parsed).ok;
                        })()}
                        helperText={(() => {
                          const parsed = parseReasoningEffortOptionsInput(effortOptionsText);
                          if (parsed.length > 0) {
                            const check = normalizeReasoningEffortOptions(parsed);
                            if (!check.ok) return check.error;
                          }
                          return t('models.modal.reasoningEffortOptionsHelp');
                        })()}
                        onChange={(e) => {
                          const raw = e.target.value;
                          setEffortOptionsText(raw);
                          const parsed = parseReasoningEffortOptionsInput(raw);
                          const nextOptions = parsed.length > 0 ? parsed : undefined;
                          setFormState(prev => ({
                            ...prev,
                            reasoningEffortOptions: nextOptions,
                            reasoningEffort: nextOptions && prev.reasoningEffort && !nextOptions.includes(prev.reasoningEffort)
                              ? undefined
                              : prev.reasoningEffort,
                          }));
                        }}
                      />
                      <FormControl fullWidth margin="dense">
                        <InputLabel id="reasoning-effort-wire-label">{t('models.modal.reasoningEffortWire')}</InputLabel>
                        <Select
                          name="reasoningEffortWire"
                          labelId="reasoning-effort-wire-label"
                          label={t('models.modal.reasoningEffortWire')}
                          value={formState.reasoningEffortWire || 'reasoning_effort'}
                          onChange={(e) => {
                            const nextWire = e.target.value as OpenAiReasoningEffortWire;
                            setFormState(prev => ({
                              ...prev,
                              reasoningEffortWire: nextWire === 'reasoning_effort' ? undefined : nextWire,
                            }));
                          }}
                        >
                          <MenuItem value="reasoning_effort">
                            {t('models.modal.reasoningEffortWire.reasoning_effort')}
                          </MenuItem>
                          <MenuItem value="chat_template_kwargs">
                            {t('models.modal.reasoningEffortWire.chat_template_kwargs')}
                          </MenuItem>
                          <MenuItem value="both">
                            {t('models.modal.reasoningEffortWire.both')}
                          </MenuItem>
                        </Select>
                        <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, ml: 1.75 }}>
                          {t('models.modal.reasoningEffortWireHelp')}
                        </Typography>
                      </FormControl>
                    </>
                  )}

                  {configurationCapabilities.thinkingLevels && (
                    <FormControl fullWidth margin="dense">
                      <InputLabel id="thinking-level-label">{t('models.modal.thinkingLevel')}</InputLabel>
                      <Select
                        name="thinkingLevel"
                        labelId="thinking-level-label"
                        label={t('models.modal.thinkingLevel')}
                        value={formState.thinkingLevel || ''}
                        onChange={(e) => setFormState(prev => ({
                          ...prev,
                          thinkingLevel: e.target.value
                            ? e.target.value as Model['thinkingLevel']
                            : undefined,
                        }))}
                      >
                        <MenuItem value=""><em>{t('models.modal.providerDefault')}</em></MenuItem>
                        {configurationCapabilities.thinkingLevels.map(level => (
                          <MenuItem key={level} value={level}>
                            {levelLabel(level)}
                          </MenuItem>
                        ))}
                      </Select>
                    </FormControl>
                  )}

                  {configurationCapabilities.thinkingBudget && (
                    <TextField
                      name="thinkingBudget"
                      margin="dense"
                      label={t('models.modal.thinkingBudget')}
                      fullWidth
                      type="number"
                      value={formState.thinkingBudget ?? ''}
                      onChange={(e) => {
                        const raw = e.target.value;
                        const parsed = raw === '' ? undefined : Number(raw);
                        setFormState(prev => ({
                          ...prev,
                          thinkingBudget: parsed !== undefined && Number.isFinite(parsed) && parsed >= -1
                            ? Math.floor(parsed)
                            : undefined,
                        }));
                      }}
                      slotProps={{ htmlInput: { min: -1, step: 1 } }}
                      helperText={t('models.modal.thinkingBudgetHelp')}
                    />
                  )}

                  {configurationCapabilities.priority && (
                    <FormControl fullWidth margin="dense">
                      <InputLabel id="service-tier-label">{t('models.modal.priority')}</InputLabel>
                      <Select
                        name="serviceTier"
                        labelId="service-tier-label"
                        label={t('models.modal.priority')}
                        value={formState.serviceTier || 'default'}
                        onChange={(e) => setFormState(prev => ({
                          ...prev,
                          serviceTier: e.target.value as Model['serviceTier'],
                        }))}
                      >
                        <MenuItem value="default">{t('models.modal.standard')}</MenuItem>
                        <MenuItem value="priority">{t('models.modal.priorityFaster')}</MenuItem>
                      </Select>
                      <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, ml: 1.75 }}>
                        {t('models.modal.priorityHelp')}
                      </Typography>
                    </FormControl>
                  )}

                  <GuidanceField
                    draft={{ ...formState, id: model.id, name: formState.name ?? '', ApiKey: '' } as Model}
                    value={formState.guidance}
                    onChange={(guidance) => setFormState(prev => ({ ...prev, guidance }))}
                  />
                  <ReasoningPatternNotice
                    pattern={formState.reasoningSchema}
                    onRemove={() => setFormState(prev => ({ ...prev, reasoningSchema: '' }))}
                  />

                  <TextField
                    name="contextWindow"
                    margin="dense"
                    label={t('models.modal.contextWindow')}
                    fullWidth
                    type="number"
                    value={formState.contextWindow ?? ''}
                    onChange={(e) => {
                      const raw = e.target.value;
                      const parsed = raw === '' ? undefined : Number(raw);
                      setFormState(prev => ({
                        ...prev,
                        contextWindow: parsed !== undefined && Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined,
                      }));
                    }}
                    helperText={t('models.modal.contextWindowHelp')}
                  />

                  <TextField
                    name="maxTurns"
                    margin="dense"
                    label={t('models.modal.maxTurns')}
                    fullWidth
                    type="number"
                    value={formState.maxTurns ?? ''}
                    onChange={(e) => {
                      const raw = e.target.value;
                      const parsed = raw === '' ? undefined : Number(raw);
                      setFormState(prev => ({
                        ...prev,
                        maxTurns: parsed !== undefined && Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined,
                      }));
                    }}
                    slotProps={{ htmlInput: { min: 1 } }}
                    helperText={t('models.modal.maxTurnsHelp')}
                  />

                  {configurationCapabilities.maxOutputTokens && (
                    <TextField
                      name="maxTokens"
                      margin="dense"
                      label={t('models.modal.maxOutputTokens')}
                      fullWidth
                      type="number"
                      value={formState.maxTokens ?? ''}
                      onChange={(e) => {
                        const raw = e.target.value;
                        const parsed = raw === '' ? undefined : Number(raw);
                        setFormState(prev => ({
                          ...prev,
                          maxTokens: parsed !== undefined && Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined,
                        }));
                      }}
                      slotProps={{ htmlInput: { min: 1 } }}
                      helperText={t('models.modal.maxOutputTokensHelp')}
                    />
                  )}
                </AdvancedSection>
              </Box>
            </Grid>
            
            {/* Right Column - Prompt Builder */}
            <Grid size={{ xs: 12, md: 6 }} sx={{ height: { xs: 400, md: '100%' }, minWidth: 0 }}>
              <Box
                sx={{
                  display: 'flex',
                  flexDirection: 'column',
                  height: '100%',
                  minHeight: 0,
                  pl: { xs: 0, md: 2 },
                }}
              >
                <Typography variant="h6" gutterBottom>
                  {t('models.modal.promptTemplate')}
                </Typography>
                <Box sx={{ flexGrow: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
                  <PromptBuilder 
                    ref={promptBuilderRef}
                    value={formState.promptTemplate || ''} 
                    onChange={(value) => handleChange('promptTemplate', value)}
                    label=""
                    height="100%"
                  />
                </Box>
              </Box>
            </Grid>
          </Grid>
          
          {/* Bind Modal */}
          {showBindModal && (
            <Box
              sx={{
                position: 'absolute',
                top: '50%',
                left: '50%',
                transform: 'translate(-50%, -50%)',
                width: { xs: 'calc(100% - 32px)', sm: 400 },
                maxWidth: 400,
                bgcolor: 'background.paper',
                boxShadow: 24,
                p: { xs: 2, sm: 4 },
                borderRadius: 1,
                zIndex: 9999,
              }}
            >
              <Typography variant="h6" component="h2" sx={{ mb: 2 }}>
                {t('models.modal.bindTitle')}
              </Typography>
              
              {Object.keys(globalEnvVars).length === 0 ? (
                <Typography sx={{ mb: 2 }}>
                  {t('models.modal.noGlobals')}
                </Typography>
              ) : (
                <Box sx={{ maxHeight: 300, overflow: 'auto', mb: 2 }}>
                  {Object.entries(globalEnvVars).map(([key, value]) => (
                    <Button
                      key={key}
                      onClick={() => handleSelectGlobalVar(key)}
                      fullWidth
                      sx={{ 
                        justifyContent: 'flex-start', 
                        textAlign: 'left',
                        mb: 1,
                        p: 1,
                        '&:hover': { bgcolor: 'action.hover' }
                      }}
                    >
                      <Box sx={{ display: 'flex', justifyContent: 'space-between', width: '100%' }}>
                        <Typography>{key}</Typography>
                        <Typography variant="body2" color="text.secondary">
                          {key.toLowerCase().includes('key') ||
                           key.toLowerCase().includes('secret') ||
                           key.toLowerCase().includes('token') ||
                           key.toLowerCase().includes('password')
                            ? '********'
                            : (typeof value === 'object' && value !== null && 'value' in value
                              ? value.value
                              : value as string)}
                        </Typography>
                      </Box>
                    </Button>
                  ))}
                </Box>
              )}
              
              <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
                <Button onClick={() => setShowBindModal(false)}>
                  {t('common.cancel')}
                </Button>
              </Box>
            </Box>
          )}
        </DialogContent>
        <DialogActions sx={{ flexShrink: 0 }}>
          {editLease.enabled && (
            <Box sx={{ flexGrow: 1 }}>
              <Button onClick={() => setChangeHistoryOpen(true)}>{t('common.whoChangedWhat')}</Button>
            </Box>
          )}
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" variant="contained" color="primary" disabled={saving}>
            {t('models.modal.save')}
          </Button>
        </DialogActions>
      </form>
      <EditConflictDialog
        conflict={editConflict?.conflict ?? null}
        mine={editConflict?.mine ?? null}
        busy={conflictBusy}
        onLoadTheirs={() => void loadTheirModel()}
        onSaveMine={() => void saveMineAnyway()}
        onClose={() => setEditConflict(null)}
      />
      {editLease.enabled && (
        <ChangeHistoryDialog
          open={changeHistoryOpen}
          kind="model"
          itemId={model.id}
          onClose={() => setChangeHistoryOpen(false)}
          onRestored={() => { void onReload?.(); }}
        />
      )}
    </Dialog>
  );
};

export default ModelModal;
