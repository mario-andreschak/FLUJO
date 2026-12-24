"use client";

import React, { useState, useEffect, useMemo, useRef } from 'react';
import type { Flow } from '@/shared/types/flow';
import { modelUsage } from '@/utils/shared/whereUsed';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Alert,
  Box,
  Button,
  ButtonGroup,
  InputAdornment,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Paper,
  TextField,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import AutoAwesomeRoundedIcon from '@mui/icons-material/AutoAwesomeRounded';
import SearchIcon from '@mui/icons-material/Search';
import TuneRoundedIcon from '@mui/icons-material/TuneRounded';
import { v4 as uuidv4 } from 'uuid';

import { useAfterMachineChangeUndone } from '@/frontend/components/MachineChanges/machineChanges';
import ModelList from '@/frontend/components/models/list/ModelList';
import AllowanceBar from '@/frontend/components/shared/AllowanceBar';
import ModelModal from '@/frontend/components/models/modal';
import ModelConnectionWizard, {
  GuidedCreationResult,
} from '@/frontend/components/models/ModelConnectionWizard';
import SubscriptionShortcuts, { subscriptionSetupStep } from '@/frontend/components/models/SubscriptionShortcuts';
import type { GuidedConnectionKind } from '@/frontend/components/models/connectionWizardCatalog';
import StickySearchBar from '@/frontend/components/shared/StickySearchBar';
import { useAutoFocusSearch } from '@/frontend/hooks/useAutoFocusSearch';
import { createLogger } from '@/utils/logger';
import { Model } from '@/shared/types';
import { resolveModelAdapter } from '@/shared/types/model/provider';
import { keyDestinationName, sameKeyDestination } from '@/shared/types/model/keyDestination';
import { getModelService, ModelResult } from '@/frontend/services/model';
import Spinner from '@/frontend/components/shared/Spinner';
import { collectFolders } from '@/utils/shared/cardGrouping';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useAskFlujoPage } from '@/frontend/contexts/AskFlujoContext';
import QuickChatDialog, {
  QuickChatStartSelection,
} from '@/frontend/components/Chat/QuickChatDialog';
import { chatService } from '@/frontend/services/chat';
import { flowService } from '@/frontend/services/flow';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { navigateWorkspaceRoute } from '@/frontend/utils/workspaceNavigation';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import FallbackPolicyDialog from '@/frontend/components/models/FallbackPolicyDialog';
import ConfirmDeleteDialog from '@/frontend/components/shared/ConfirmDeleteDialog';
import { useHydrated } from '@/frontend/hooks/useBrowserValue';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';

const log = createLogger('app/models/ModelClient');

function errorMessage(error: unknown): string | undefined {
  return error instanceof Error ? error.message : undefined;
}

const blankModelDraft = (): Model => ({
  id: uuidv4(),
  name: '',
  displayName: '',
  description: '',
  ApiKey: '',
  baseUrl: '',
  provider: 'openai',
  promptTemplate: '',
  temperature: '0.0',
} as Model);

export default function ModelClient() {
  const { t, formatList } = useI18n();
  const { settings } = useStorage();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [models, setModels] = useState<Model[]>([]);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  // #372: caret placed automatically; this page scrolls the document, so the
  // search toolbar also needs to stay pinned while scrolling (see wrapper below).
  const searchInputRef = useAutoFocusSearch();
  const [error, setError] = useState<string | null>(null);
  const deletingModelIdsRef = useRef(new Set<string>());
  const [isLoading, setIsLoading] = useState(false);
  // The model service lives in the browser: it is ready once this page has hydrated.
  const serviceReady = useHydrated();
  const [addMenuAnchor, setAddMenuAnchor] = useState<HTMLElement | null>(null);
  const [quickChatModel, setQuickChatModel] = useState<
    Pick<Model, 'id' | 'name' | 'displayName'> | null
  >(null);
  const [conversionModel, setConversionModel] = useState<
    Pick<Model, 'id' | 'name' | 'displayName'> | null
  >(null);
  const [conversionCreationId, setConversionCreationId] = useState<string | null>(null);
  // In-memory draft for a brand-new model (add mode). It is NOT persisted to disk until the
  // user clicks Save, which replaces the old approach of writing a "preliminary" model record
  // immediately and cleaning it up on cancel.
  const [newModelDraft, setNewModelDraft] = useState<Model | null>(
    () => searchParams.get('add') === 'manual' ? blankModelDraft() : null,
  );
  const [policyDraft, setPolicyDraft] = useState<Model | null>(null);
  // #374: whether THIS instance pushed the current `?edit=`/`?add=` history
  // entry (vs. it being present on initial load from a deep link) — lets
  // closing prefer `router.back()` (a clean history stack) over `router.push`
  // while still falling back safely for a direct deep link.
  const modalPushedByUsRef = useRef(false);

  useAfterMachineChangeUndone('model', () => {
    void getModelService().loadModels().then(setModels).catch((loadError: unknown) => log.warn('Could not reload the models after an undo', loadError));
  });

  useAskFlujoPage({
    scopeId: 'models:dashboard',
    pageType: 'models',
    route: '/models',
    title: 'AI Setup',
    data: {
      models: models.map(model => ({
        ...model,
        ApiKey: model.ApiKey ? '[REDACTED]' : '',
      })),
      searchTerm,
    },
    capabilities: {
      notes: ['API keys are intentionally redacted before model configuration enters AI context.'],
    },
  });

  const addMode = searchParams.get('add');
  const isWizardOpen = addMode === '1';
  const wizardSetup = subscriptionSetupStep(searchParams.get('setup'));
  const isManualAddMode = addMode === 'manual';

  // Create the draft once when entering add mode; clear it when leaving.
  useResetOnChange(isManualAddMode, (manual) => {
    setNewModelDraft(prev => manual ? prev ?? blankModelDraft() : null);
  });


  // Models must be loaded by the browser only after WorkspaceBootstrap has
  // installed the selected workspace on fetch. Server components have no
  // access to the browser's selection and would otherwise seed this page with
  // default-workspace models.
  useEffect(() => {
    if (!serviceReady) return;
    let cancelled = false;
    void getModelService().loadModels()
      .then(loaded => {
        if (!cancelled) setModels(loaded);
      })
      .catch(loadError => {
        log.error('Failed to load models', loadError);
        if (!cancelled) setError(t('models.error.description'));
      })
      .finally(() => {
        if (!cancelled) setModelsLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [serviceReady, t]);

  // Where-used (#1278): which agents and fallback policies use each model.
  // Best effort — without flows the cards simply omit the "Used by" chip.
  const [usageFlows, setUsageFlows] = useState<Flow[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => flowService.loadFlows())
      .then(loaded => { if (!cancelled) setUsageFlows(loaded); })
      .catch(loadError => log.warn('Could not load agents for where-used', loadError));
    return () => { cancelled = true; };
  }, [models.length]);
  const usage = useMemo(() => usageFlows ? modelUsage(usageFlows, models) : undefined, [usageFlows, models]);

  // Show loading spinner if service is not ready
  if (!serviceReady || !modelsLoaded) {
    log.debug('Waiting for model service to be ready...');
    return <Spinner />;
  }

  // Get modal state from URL
  const editId = searchParams.get('edit');
  // In add mode the model comes from the in-memory draft; in edit mode from the loaded list.
  const currentModel: Model | null = isManualAddMode
    ? newModelDraft
    : (editId ? models.find(m => m.id === editId) ?? null : null);
  const isModalOpen = isManualAddMode ? Boolean(newModelDraft) : Boolean(editId);

  const handleSave = async (model: Model): Promise<ModelResult> => {
    log.info('Saving model', { modelId: model.id, modelName: model.name, mode: isManualAddMode ? 'add' : 'update' });
    setIsLoading(true);
    try {
      const service = getModelService();
      // First-time save of a new model creates it; otherwise update the existing record.
      // A duplicate keeps its source's stored credential (the modal only sees the mask).
      const credentialSourceId = (newModelDraft as (Model & { credentialSourceId?: string }) | null)?.credentialSourceId;
      const result = isManualAddMode
        ? await service.addModel(credentialSourceId ? { ...model, credentialSourceId } as Model : model)
        : await service.updateModel(model);
      if (result.success) {
        // Refresh models list
        const updatedModels = await service.loadModels();
        setModels(updatedModels);
        if (model.ApiKey && !result.model?.ApiKey) {
          setError(t('models.modal.apiKeyNeededAgain', { place: keyDestinationName(models.find(item => item.id === model.id) ?? model) }));
        }

        // Save and cancel consume the same modal history entry.
        await handleCloseModal();
        return { success: true, model: result.model };
      } else if (result.conflict) {
        // Multi-user mode (#575): the editor asks what to keep; no page-wide error.
        return { success: false, error: result.error, conflict: result.conflict };
      } else {
        setError(result.error || t('models.saveFailed'));
        return { success: false, error: result.error };
      }
    } catch (error: unknown) {
      log.error('Failed to save model', error);
      setError(errorMessage(error) || t('models.saveFailedRetry'));
      return { success: false, error: errorMessage(error) || t('models.saveFailed') };
    } finally {
      setIsLoading(false);
    }
  };
  
  const handleEdit = async (model: Model): Promise<ModelResult> => {
    log.info('Editing model', { modelId: model.id, modelName: model.name });
    // Open modal by adding query param — a real history entry (#374) so Back
    // closes the modal instead of leaving `/models`.
    modalPushedByUsRef.current = true;
    router.push(`/models?edit=${model.id}`);
    return { success: true };
  };

  /** Shows the models FLUJO added on its own for subscriptions found on this computer (#1740). */
  const reloadModels = () => {
    void getModelService().loadModels().then(setModels);
  };

  const openWizard = (setup?: GuidedConnectionKind) => {
    log.info('Opening guided model connection wizard');
    setAddMenuAnchor(null);
    modalPushedByUsRef.current = true;
    router.push(setup ? `/models?add=1&setup=${encodeURIComponent(setup)}` : '/models?add=1');
  };

  const handleAdd = async () => openWizard();

  /** Open the add modal pre-filled from an existing model (#1278). Its stored
   * credential is copied by the server, never sent to the browser. */
  const handleDuplicate = (source: Model) => {
    log.info('Duplicating model', { modelId: source.id });
    const { favorite: _favorite, ...settings } = source;
    const taken = new Set(models.map(item => (item.displayName || '').toLowerCase()));
    const base = t('models.duplicateName', { name: source.displayName || source.name });
    let displayName = base;
    for (let index = 2; taken.has(displayName.toLowerCase()); index++) displayName = `${base} ${index}`;
    setNewModelDraft({ ...settings, id: uuidv4(), displayName, credentialSourceId: source.id } as Model);
    modalPushedByUsRef.current = true;
    router.push('/models?add=manual');
  };

  const handleManualAdd = () => {
    log.info('Opening manual add-model modal');
    setAddMenuAnchor(null);
    // The draft lives in memory until the user saves.
    if (isWizardOpen) {
      // Guided and manual setup are two views of one modal. Keep its original
      // history ownership so closing cannot return to and reopen the wizard.
      router.replace('/models?add=manual');
      return;
    }
    modalPushedByUsRef.current = true;
    router.push('/models?add=manual');
  };

  const handleGuidedCreate = async (candidates: Model[]): Promise<GuidedCreationResult> => {
    log.info('Creating guided model bundle', { count: candidates.length });
    setIsLoading(true);
    setError(null);
    const created: Model[] = [];
    const existing: Model[] = [];

    try {
      const service = getModelService();
      const current = await service.loadModels();
      const known = [...current];

      for (const candidate of candidates) {
        // Re-running a completed (or partially completed) wizard path is
        // idempotent: reuse the connection identity and custom settings, but
        // apply credentials explicitly entered on this attempt (e.g. a typo
        // correction or a rotated key).
        const match = known.find((model) =>
          model.provider === candidate.provider &&
          resolveModelAdapter(model.provider, model.adapter) === resolveModelAdapter(candidate.provider, candidate.adapter) &&
          model.name.trim().toLowerCase() === candidate.name.trim().toLowerCase() &&
          (!candidate.ApiKey?.trim() || candidate.provider === 'ollama' || sameKeyDestination(model, candidate)) &&
          (candidate.provider !== 'azure' || (
            (model.baseUrl || '').replace(/\/+$/, '').toLowerCase() ===
              (candidate.baseUrl || '').replace(/\/+$/, '').toLowerCase() &&
            model.azureApiVersion === candidate.azureApiVersion
          ))
        );
        if (match) {
          // The Antigravity wizard explicitly chooses between an API key and
          // the host account login. Clearing a saved key applies that choice.
          const clearsAntigravityKey = candidate.provider === 'antigravity-cli' &&
            !candidate.ApiKey?.trim() && Boolean(match.ApiKey?.trim());
          if ((candidate.ApiKey?.trim() && candidate.provider !== 'ollama') || clearsAntigravityKey) {
            const result = await service.updateModel({ ...match, ApiKey: candidate.ApiKey ?? '' });
            if (!result.success || !result.model) {
              setModels(await service.loadModels());
              return { success: false, created, existing, error: result.error || t('models.saveFailed') };
            }
            existing.push(result.model);
            known[known.indexOf(match)] = result.model;
          } else {
            existing.push(match);
          }
          continue;
        }

        // Display names are globally unique in FLUJO. Preserve a user's
        // unrelated connection and give the guided model a readable suffix.
        const baseDisplayName = candidate.displayName || candidate.name;
        let displayName = baseDisplayName;
        let suffix = 2;
        while (known.some((model) => model.displayName?.trim().toLowerCase() === displayName.trim().toLowerCase())) {
          displayName = `${baseDisplayName} (${suffix})`;
          suffix += 1;
        }

        const result = await service.addModel({ ...candidate, displayName });
        if (!result.success || !result.model) {
          const updated = await service.loadModels();
          setModels(updated);
          return {
            success: false,
            created,
            existing,
            error: result.error || t('models.createNamedFailed', { name: displayName }),
          };
        }
        created.push(result.model);
        known.push(result.model);
      }

      const updated = await service.loadModels();
      setModels(updated);
      router.refresh();
      return { success: true, created, existing };
    } catch (guidedError: unknown) {
      log.error('Failed to create guided model bundle', guidedError);
      const message = errorMessage(guidedError) || t('models.guidedBundleFailed');
      setError(message);
      return { success: false, created, existing, error: message };
    } finally {
      setIsLoading(false);
    }
  };

  const confirmDeleteModel = models.find(model => model.id === confirmDeleteId);
  const requestDelete = async (modelId: string) => { setConfirmDeleteId(modelId); };

  const handleDelete = async (modelId: string) => {
    if (deletingModelIdsRef.current.has(modelId)) return;
    deletingModelIdsRef.current.add(modelId);
    log.info('Deleting model', { modelId });
    setIsLoading(true);
    try {
      const service = getModelService();
      const result = await service.deleteModel(modelId);
      if (result.success) {
        setModels(await service.loadModels());
        return;
      }
      const reloaded = await service.tryLoadModels();
      if (reloaded) setModels(reloaded);
      const current = reloaded ?? models;
      if (!current.some((model) => model.id === modelId)) return;
      const policies = current.filter((model) => model.fallbackPolicy?.modelIds?.includes(modelId));
      setError(policies.length > 0
        ? t('models.deleteInPolicy', { policies: formatList(policies.map((policy) => policy.displayName || policy.name)) })
        : t('models.deleteFailed'));
    } catch (error) {
      log.error('Failed to delete model', error);
      setError(t('models.deleteFailed'));
    } finally {
      deletingModelIdsRef.current.delete(modelId);
      setIsLoading(false);
    }
  };

  // Assign or clear a model's organizing folder (#80). Reuses the normal update
  // path: we re-load the fresh record (whose ApiKey arrives MASKED from the
  // backend) and PUT it back with the new folder. The backend treats the masked
  // placeholder as "keep the stored key unchanged", so a folder-only save can
  // neither leak nor clobber an API key.
  const handleSetFolder = async (modelId: string, folder: string | undefined) => {
    log.info('Setting model folder', { modelId, folder });
    setIsLoading(true);
    try {
      const service = getModelService();
      const model = await service.getModel(modelId);
      if (!model) {
        setError(t('models.notFound'));
        return;
      }
      const result = await service.updateModel({ ...model, folder });
      if (!result.success) {
        setError(result.error || t('models.moveFailed'));
        return;
      }
      const updatedModels = await service.loadModels();
      setModels(updatedModels);
    } catch (error: unknown) {
      log.error('Failed to set model folder', error);
      setError(errorMessage(error) || t('models.moveFailedRetry'));
    } finally {
      setIsLoading(false);
    }
  };

  // Toggle a model's favorite flag (#146). Reuses the same update seam as folders:
  // re-load the fresh record (whose ApiKey arrives MASKED from the backend) and
  // PUT it back with the flipped flag. The backend treats the masked placeholder
  // as "keep the stored key unchanged", so a favorite-only save can neither leak
  // nor clobber an API key. Missing/false reads as "not a favorite".
  const handleToggleFavorite = async (modelId: string) => {
    log.info('Toggling model favorite', { modelId });
    setIsLoading(true);
    try {
      const service = getModelService();
      const model = await service.getModel(modelId);
      if (!model) {
        setError(t('models.notFound'));
        return;
      }
      const nextFavorite = !model.favorite;
      const result = await service.updateModel({ ...model, favorite: nextFavorite || undefined });
      if (!result.success) {
        setError(result.error || t('models.favoriteFailed'));
        return;
      }
      const updatedModels = await service.loadModels();
      setModels(updatedModels);
    } catch (error: unknown) {
      log.error('Failed to toggle model favorite', error);
      setError(errorMessage(error) || t('models.favoriteFailedRetry'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleOpenConversion = (modelId: string) => {
    const model = models.find((candidate) => candidate.id === modelId);
    if (!model) {
      setError(t('models.notFound'));
      return;
    }
    // Keep the conversion boundary credential-free: only public identity fields
    // cross into dialog state, never the model's ApiKey or provider settings.
    setConversionModel({
      id: model.id,
      name: model.name,
      displayName: model.displayName,
    });
    setConversionCreationId(uuidv4());
  };

  const handleOpenQuickChat = (modelId: string) => {
    const model = models.find(item => item.id === modelId);
    if (!model) return;
    setQuickChatModel({
      id: model.id,
      name: model.name,
      displayName: model.displayName,
    });
  };

  const handleCloseQuickChat = () => {
    setQuickChatModel(null);
  };

  const handleStartQuickChat = async (selection: QuickChatStartSelection) => {
    const conversationId = uuidv4();
    const { flow } = await chatService.synthesizeQuickChat({
      conversationId,
      modelId: selection.modelId,
      servers: selection.servers,
      systemPrompt: selection.systemPrompt,
    });
    const now = Date.now();
    const created = await chatService.createConversation({
      id: conversationId,
      title: t('chat.page.quickChat'),
      flowId: flow.id,
      flowSnapshot: flow,
      createdAt: now,
      updatedAt: now,
    });
    handleCloseQuickChat();
    navigateWorkspaceRoute(
      router,
      withWorkspaceUrl(magicLinkPath({ kind: 'conversation', id: created.id })),
    );
  };

  const handleCloseConversion = () => {
    setConversionModel(null);
    setConversionCreationId(null);
  };

  const handleCreateAgent = async (selection: QuickChatStartSelection) => {
    if (!conversionModel || !conversionCreationId || !selection.flowName) {
      throw new Error(t('models.agent.invalidSelection'));
    }
    const created = await flowService.createModelAgent({
      creationId: conversionCreationId,
      modelId: conversionModel.id,
      name: selection.flowName,
      servers: selection.servers,
      systemPrompt: selection.systemPrompt,
    });
    handleCloseConversion();
    navigateWorkspaceRoute(
      router,
      withWorkspaceUrl(magicLinkPath({
        kind: 'flow-editor',
        id: created.flowId,
        extra: { authoringMode: 'advanced' },
      })),
    );
  };

  const handleCloseModal = async () => {
    // Nothing to clean up: an unsaved new model only ever lived in memory.
    setNewModelDraft(null);
    if (modalPushedByUsRef.current) {
      // Pop the entry this instance pushed when it opened, so Back afterwards
      // leaves `/models` instead of re-opening the modal.
      modalPushedByUsRef.current = false;
      router.back();
    } else {
      // Opened from a deep link (e.g. a CopyLinkButton'd `/models?edit=<id>`
      // URL) with nothing safe to pop back to.
      router.replace('/models');
    }
  };

  // Filter models by name/displayName for the search box (consistent with the
  // Flows and MCP list pages, which both offer search).
  const filteredModels = searchTerm.trim()
    ? models.filter(m => {
        const q = searchTerm.toLowerCase();
        return (
          (m.displayName || '').toLowerCase().includes(q) ||
          (m.name || '').toLowerCase().includes(q)
        );
      })
    : models;

  return (
    <>
      {/* Toolbar with search + add, matching the Flows/MCP list toolbars */}
      <StickySearchBar mode="container">
      <Paper
        elevation={0}
        variant="outlined"
        sx={{ mb: 2.5, p: 1.2, borderRadius: 3 }}
      >
        <Box
          sx={{
            display: 'flex',
            flexDirection: { xs: 'column', sm: 'row' },
            gap: 1,
            alignItems: { xs: 'stretch', sm: 'center' },
            justifyContent: 'space-between',
          }}
        >
          <TextField
            placeholder={t('models.searchPlaceholder')}
            variant="outlined"
            size="small"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            inputRef={searchInputRef}
            slotProps={{ input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" />
                </InputAdornment>
              ),
            } }}
            sx={{ maxWidth: { sm: 300 }, width: '100%' }}
          />
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            {/* A fallback needs at least two AIs to choose between (#1567). */}
            {models.filter(item => !item.fallbackPolicy).length >= 2 && (
              <Button variant="outlined" startIcon={<AddIcon />} onClick={() => setPolicyDraft({
                id: uuidv4(), name: 'policy/', ApiKey: '', fallbackPolicy: { modelIds: [] },
              })}>{t('models.policy.create')}</Button>
            )}
            <ButtonGroup variant="contained" color="primary" aria-label={t('models.connectionOptionsAria')}>
              <Button startIcon={<AddIcon />} onClick={handleAdd} data-tour="add-model">
                {t('models.connectAi')}
              </Button>
              <Button
                size="small"
                aria-label={t('models.moreOptionsAria')}
                aria-controls={addMenuAnchor ? 'add-model-menu' : undefined}
                aria-haspopup="menu"
                aria-expanded={addMenuAnchor ? 'true' : undefined}
                onClick={(event) => setAddMenuAnchor(event.currentTarget)}
                sx={{ px: 0.8, minWidth: 40 }}
              >
                <ArrowDropDownIcon />
              </Button>
            </ButtonGroup>
            <Menu
              id="add-model-menu"
              anchorEl={addMenuAnchor}
              open={Boolean(addMenuAnchor)}
              onClose={() => setAddMenuAnchor(null)}
            >
              <MenuItem onClick={handleAdd}>
                <ListItemIcon><AutoAwesomeRoundedIcon fontSize="small" /></ListItemIcon>
                <ListItemText primary={t('models.guidedConnection')} secondary={t('models.guidedConnectionDescription')} />
              </MenuItem>
              <MenuItem onClick={handleManualAdd}>
                <ListItemIcon><TuneRoundedIcon fontSize="small" /></ListItemIcon>
                <ListItemText primary={t('models.manualCreation')} secondary={t('models.manualCreationDescription')} />
              </MenuItem>
            </Menu>
          </Box>
        </Box>
      </Paper>
      </StickySearchBar>
      <AllowanceBar overview />

      {error && (
        <Box sx={{ mb: 2 }}>
          <Alert severity="error" onClose={() => setError(null)}>
            {error}
          </Alert>
        </Box>
      )}

      <ModelList
        models={filteredModels}
        isLoading={isLoading}
        onAdd={handleAdd}
        onUpdate={handleEdit}
        onDelete={requestDelete}
        onDuplicate={handleDuplicate}
        usage={usage}
        onQuickChat={settings?.modelAccess?.quickChat === false ? undefined : handleOpenQuickChat}
        onConvertToAgent={handleOpenConversion}
        folders={collectFolders(models, (m) => m.folder)}
        onSetFolder={handleSetFolder}
        onToggleFavorite={handleToggleFavorite}
        emptyShortcuts={(
          <SubscriptionShortcuts
            onUseModel={async model => {
              const result = await handleGuidedCreate([model]);
              if (!result.success) setError(result.error || t('models.saveFailed'));
            }}
            onOpenSetup={openWizard}
            onModelsAdded={reloadModels}
          />
        )}
      />

      {quickChatModel && (
        <QuickChatDialog
          open
          onClose={handleCloseQuickChat}
          onStart={handleStartQuickChat}
          initialModelId={quickChatModel.id}
        />
      )}

      {conversionModel && (
        <QuickChatDialog
          open
          onClose={handleCloseConversion}
          onStart={handleCreateAgent}
          initialModelId={conversionModel.id}
          lockModelSelection
          initialFlowName={`${conversionModel.displayName || conversionModel.name} Agent`}
          flowNameLabel={t('models.agent.nameLabel')}
          title={t('models.agent.title')}
          helpText={t('models.agent.help')}
          serversLabel={t('models.agent.connectedApps')}
          noServersText={t('models.agent.noApps')}
          submitLabel={t('models.agent.saveAndOpen')}
          submittingLabel={t('models.agent.saving')}
          connectedServersOnly
          selectApps
        />
      )}

      <ModelConnectionWizard
        open={isWizardOpen}
        onClose={handleCloseModal}
        onManualCreation={handleManualAdd}
        onCreateModels={handleGuidedCreate}
        onModelsAdded={reloadModels}
        initialSetup={wizardSetup}
      />

      {/* Only render modal when we have a valid model ID */}
      {(policyDraft || (isModalOpen && currentModel?.fallbackPolicy)) && (
        <FallbackPolicyDialog key={(policyDraft || currentModel)!.id} model={(policyDraft || currentModel)!} models={models}
          onClose={() => { if (policyDraft) setPolicyDraft(null); else void handleCloseModal(); }}
          onSave={async policy => {
            const service = getModelService();
            const result = policyDraft ? await service.addModel(policy) : await service.updateModel(policy);
            if (result.success) {
              setModels(await service.loadModels());
              if (policyDraft) setPolicyDraft(null); else await handleCloseModal();
            }
            return result;
          }} />
      )}
      {isModalOpen && currentModel && !currentModel.fallbackPolicy ? (
          <ModelModal
            open={isModalOpen}
            model={currentModel}
            onSave={handleSave}
            onClose={handleCloseModal}
            onReload={async () => setModels(await getModelService().loadModels())}
          />
        ) : null
      }
      <ConfirmDeleteDialog
        name={confirmDeleteModel ? confirmDeleteModel.displayName || confirmDeleteModel.name : null}
        confirmLabel={t('models.card.deleteAria')}
        onCancel={() => setConfirmDeleteId(null)}
        onConfirm={() => { if (confirmDeleteId) void handleDelete(confirmDeleteId); setConfirmDeleteId(null); }}
      />
    </>
  );
}
