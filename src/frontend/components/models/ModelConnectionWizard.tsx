"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogContent,
  FormControlLabel,
  IconButton,
  LinearProgress,
  Paper,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { alpha, keyframes, useTheme } from '@mui/material/styles';
import type { SvgIconComponent } from '@mui/icons-material';
import ArrowBackRoundedIcon from '@mui/icons-material/ArrowBackRounded';
import AutoAwesomeRoundedIcon from '@mui/icons-material/AutoAwesomeRounded';
import BoltRoundedIcon from '@mui/icons-material/BoltRounded';
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import CloudQueueRoundedIcon from '@mui/icons-material/CloudQueueRounded';
import ComputerRoundedIcon from '@mui/icons-material/ComputerRounded';
import CreditCardRoundedIcon from '@mui/icons-material/CreditCardRounded';
import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded';
import KeyRoundedIcon from '@mui/icons-material/KeyRounded';
import OpenInNewRoundedIcon from '@mui/icons-material/OpenInNewRounded';
import RocketLaunchRoundedIcon from '@mui/icons-material/RocketLaunchRounded';
import SavingsRoundedIcon from '@mui/icons-material/SavingsRounded';
import SchoolRoundedIcon from '@mui/icons-material/SchoolRounded';
import SmartToyRoundedIcon from '@mui/icons-material/SmartToyRounded';
import TerminalRoundedIcon from '@mui/icons-material/TerminalRounded';
import TuneRoundedIcon from '@mui/icons-material/TuneRounded';
import WorkspacePremiumRoundedIcon from '@mui/icons-material/WorkspacePremiumRounded';

import AskFlujoButton from '@/frontend/components/AskFlujo/AskFlujoButton';
import BugReportButton from '@/frontend/components/BugReport/BugReportButton';
import { Model } from '@/shared/types';
import type { NormalizedModel } from '@/shared/types/model/response';
import { modelService } from '@/frontend/services/model';
import { AZURE_OPENAI_DEFAULT_API_VERSION } from '@/shared/types/model/provider';
import { readNdjsonStream } from '@/frontend/utils/ndjsonReader';
import {
  buildGuidedModels,
  GuidedConnectionKind,
  guidedBundleNames,
} from './connectionWizardCatalog';
import AntigravitySignInPanel, { type AntigravityAccountStatus } from './AntigravitySignInPanel';
import SubscriptionShortcuts from './SubscriptionShortcuts';
import { antigravityProblemSentence } from './antigravityProblemText';
import { antigravityProblemReply } from '@/shared/types/model/antigravitySignInFlow';
import type { Translator } from '@/frontend/i18n/core';
import ServerAddressField from '@/frontend/components/Settings/ServerAddressField';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { useSetupStepFocus } from '@/frontend/hooks/useSetupStepFocus';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import { useLater, useTimeout } from '@/frontend/hooks/timing';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { useModelTest } from '@/frontend/components/models/list/useModelTest';
import ScienceRoundedIcon from '@mui/icons-material/ScienceRounded';

type Experience = 'beginner' | 'familiar';
type WizardStep =
  | 'welcome'
  | 'budget'
  | 'location'
  | 'free-provider'
  | 'subscription-provider'
  | 'paid-provider'
  | 'setup'
  | 'success';
type InstallTool = 'claude' | 'codex' | 'ollama';
/** The Antigravity model list on the Google sign-in of the computer running FLUJO, which shows whether it is signed in. */
type AntigravityAccountCheck =
  | { state: 'idle' | 'loading' }
  | { state: 'listed'; models: NormalizedModel[] }
  | { state: 'failed'; error: unknown };

/** Why the wizard cannot finish on the computer's Google sign-in yet, told from what the model list load found. */
function antigravityAccountBlocker(t: Translator, check: AntigravityAccountCheck): string {
  if (check.state === 'listed') return t('models.modal.antigravityCli.unavailable');
  if (check.state !== 'failed') return t('models.antigravitySignIn.stillChecking');
  const problem = antigravityProblemReply(check.error);
  if (!problem) return t('models.modal.antigravityCli.unavailable');
  return problem.code === 'sign_in_required' ? t('models.antigravitySignIn.signInFirst') : antigravityProblemSentence(t, problem);
}

interface SetupHost {
  platform: string;
  installMode: 'git' | 'container' | 'npm' | 'desktop';
  oneClickInstall: boolean;
  codex?: { bundled: boolean; loginCommand?: string };
}

interface OllamaCapability {
  enabled: boolean;
  ollamaReachable: boolean;
  ollamaUrl: string;
  platform: string;
  suggestedModel: string;
  installedModels: string[];
  totalRamBytes?: number;
}

export interface GuidedCreationResult {
  success: boolean;
  created: Model[];
  existing: Model[];
  error?: string;
}

export interface ModelConnectionWizardProps {
  open: boolean;
  onClose: () => void;
  onManualCreation: () => void;
  onCreateModels: (models: Model[]) => Promise<GuidedCreationResult>;
  /** FLUJO added models on its own for subscriptions found on this computer. */
  onModelsAdded?: () => void;
  /** Open on this setup step instead of the first screen, e.g. a subscription chosen in the empty model list. */
  initialSetup?: GuidedConnectionKind;
}

const drift = keyframes`
  0%, 100% { transform: translate3d(0, 0, 0) rotate(0deg); }
  50% { transform: translate3d(0, -9px, 0) rotate(5deg); }
`;

const arrive = keyframes`
  from { opacity: 0; transform: translate3d(18px, 0, 0) scale(.985); }
  to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
`;

const pop = keyframes`
  0% { transform: scale(.6) rotate(-12deg); opacity: 0; }
  70% { transform: scale(1.08) rotate(3deg); opacity: 1; }
  100% { transform: scale(1) rotate(0); opacity: 1; }
`;

const setupCopy: Record<Exclude<GuidedConnectionKind, 'ollama'>, {
  eyebrow: TranslationKey;
  title: TranslationKey;
  summary: TranslationKey;
  accountUrl?: string;
  accountLabel?: TranslationKey;
  keyLabel?: TranslationKey;
  note: TranslationKey;
}> = {
  'openrouter-free': {
    eyebrow: 'models.wizard.copy.freeOnline',
    title: 'models.wizard.openrouterFree.title',
    summary: 'models.wizard.openrouterFree.summary',
    accountUrl: 'https://openrouter.ai/settings/keys',
    accountLabel: 'models.wizard.openrouterFree.account',
    keyLabel: 'models.wizard.openrouterKey',
    note: 'models.wizard.openrouterFree.note',
  },
  'requesty-free': {
    eyebrow: 'models.wizard.copy.freeOnline',
    title: 'models.wizard.requestyFree.title',
    summary: 'models.wizard.requestyFree.summary',
    accountUrl: 'https://app.requesty.ai/api-keys',
    accountLabel: 'models.wizard.requestyFree.account',
    keyLabel: 'models.wizard.requestyKey',
    note: 'models.wizard.requestyFree.note',
  },
  'openrouter-paid': {
    eyebrow: 'models.wizard.copy.paygOnline',
    title: 'models.wizard.openrouterPaid.title',
    summary: 'models.wizard.openrouterPaid.summary',
    accountUrl: 'https://openrouter.ai/settings/keys',
    accountLabel: 'models.wizard.openrouterPaid.account',
    keyLabel: 'models.wizard.openrouterKey',
    note: 'models.wizard.openrouterPaid.note',
  },
  'requesty-paid': {
    eyebrow: 'models.wizard.copy.paygOnline',
    title: 'models.wizard.requestyPaid.title',
    summary: 'models.wizard.requestyPaid.summary',
    accountUrl: 'https://app.requesty.ai/api-keys',
    accountLabel: 'models.wizard.requestyPaid.account',
    keyLabel: 'models.wizard.requestyKey',
    note: 'models.wizard.requestyPaid.note',
  },
  azure: {
    eyebrow: 'models.wizard.copy.azure',
    title: 'models.wizard.azure.title',
    summary: 'models.wizard.azure.summary',
    accountUrl: 'https://ai.azure.com/',
    accountLabel: 'models.wizard.azure.account',
    keyLabel: 'models.wizard.azure.key',
    note: 'models.wizard.azure.note',
  },
  'claude-subscription': {
    eyebrow: 'models.wizard.copy.claudeSubscription',
    title: 'models.wizard.claude.title',
    summary: 'models.wizard.claude.summary',
    keyLabel: 'models.wizard.claude.key',
    note: 'models.wizard.claude.note',
  },
  'codex-subscription': {
    eyebrow: 'models.wizard.copy.chatgptSubscription',
    title: 'models.wizard.codex.title',
    summary: 'models.wizard.codex.summary',
    note: 'models.wizard.codex.note',
  },
  'antigravity-cli': {
    eyebrow: 'models.wizard.antigravityCli.eyebrow',
    title: 'models.wizard.antigravityCli.title',
    summary: 'models.wizard.antigravityCli.summary',
    keyLabel: 'models.wizard.gemini.key',
    note: 'models.wizard.antigravityCli.note',
  },
  'gemini-native': {
    eyebrow: 'models.wizard.copy.googleNative',
    title: 'models.wizard.gemini.title',
    summary: 'models.wizard.gemini.summary',
    accountUrl: 'https://aistudio.google.com/app/apikey',
    accountLabel: 'models.wizard.gemini.account',
    keyLabel: 'models.wizard.gemini.key',
    note: 'models.wizard.gemini.note',
  },
};

function OptionCard({
  icon: Icon,
  title,
  description,
  badge,
  onClick,
}: {
  icon: SvgIconComponent;
  title: string;
  description: string;
  badge?: string;
  onClick: () => void;
}) {
  const theme = useTheme();
  return (
    <Paper
      component="button"
      type="button"
      variant="outlined"
      onClick={onClick}
      sx={{
        position: 'relative',
        width: '100%',
        minHeight: 132,
        p: 2.2,
        borderRadius: 3,
        color: 'text.primary',
        textAlign: 'left',
        cursor: 'pointer',
        font: 'inherit',
        background: `linear-gradient(145deg, ${alpha(theme.palette.primary.main, 0.08)}, ${alpha(theme.palette.background.paper, 0.72)} 55%)`,
        transition: 'transform 180ms ease, border-color 180ms ease, box-shadow 180ms ease',
        '&:hover': {
          transform: 'translateY(-3px) rotate(-.2deg)',
          borderColor: alpha(theme.palette.primary.main, 0.7),
          boxShadow: `0 16px 38px ${alpha(theme.palette.primary.main, 0.16)}`,
        },
        '@media (prefers-reduced-motion: reduce)': { transition: 'none', '&:hover': { transform: 'none' } },
        '&:focus-visible': {
          outline: `3px solid ${alpha(theme.palette.primary.main, 0.3)}`,
          outlineOffset: 3,
        },
      }}
    >
      {badge ? <Chip label={badge} size="small" color="primary" sx={{ position: 'absolute', top: 12, right: 12 }} /> : null}
      <Box
        sx={{
          width: 43,
          height: 43,
          display: 'grid',
          placeItems: 'center',
          mb: 1.3,
          borderRadius: 2.4,
          color: 'primary.main',
          bgcolor: alpha(theme.palette.primary.main, 0.12),
        }}
      >
        <Icon />
      </Box>
      <Typography variant="subtitle1" sx={{ fontWeight: 720, pr: badge ? 7 : 0 }}>{title}</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.45 }}>{description}</Typography>
    </Paper>
  );
}

function ChoiceGrid({ children }: { children: React.ReactNode }) {
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' }, gap: 1.5 }}>
      {children}
    </Box>
  );
}

function CommandRow({ command, copied, onCopy }: { command: string; copied: boolean; onCopy: () => void }) {
  const theme = useTheme();
  const { t } = useI18n();
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1.5, py: 1, borderRadius: 2, bgcolor: alpha(theme.palette.common.black, theme.palette.mode === 'dark' ? 0.26 : 0.055) }}>
      <TerminalRoundedIcon fontSize="small" color="action" />
      <Typography component="code" variant="body2" sx={{ flex: 1, minWidth: 0, color: 'text.primary', bgcolor: 'transparent', overflowWrap: 'anywhere', fontFamily: 'var(--font-geist-mono), ui-monospace, monospace' }}>
        {command}
      </Typography>
      <Tooltip title={copied ? t('models.wizard.copied') : t('models.wizard.copyCommand')}>
        <IconButton size="small" onClick={onCopy} aria-label={t('models.wizard.copyCommandAria', { command })}>
          {copied ? <CheckCircleRoundedIcon color="success" fontSize="small" /> : <ActionIcon.Copy fontSize="small" />}
        </IconButton>
      </Tooltip>
    </Box>
  );
}

export default function ModelConnectionWizard({
  open,
  onClose,
  onManualCreation,
  onCreateModels,
  onModelsAdded,
  initialSetup,
}: ModelConnectionWizardProps) {
  const theme = useTheme();
  const { t, tp } = useI18n();
  const { titleId, stepContentRef } = useSetupStepFocus(open);
  const [step, setStep] = useState<WizardStep>(initialSetup ? 'setup' : 'welcome');
  const [history, setHistory] = useState<WizardStep[]>(initialSetup ? ['welcome'] : []);
  const [experience, setExperience] = useState<Experience>('beginner');
  const [kind, setKind] = useState<GuidedConnectionKind | null>(initialSetup ?? null);
  const [apiKey, setApiKey] = useState('');
  const [azureEndpoint, setAzureEndpoint] = useState('');
  const [azureDeployment, setAzureDeployment] = useState('');
  const [azureApiVersion, setAzureApiVersion] = useState(AZURE_OPENAI_DEFAULT_API_VERSION);
  const [confirmedLogin, setConfirmedLogin] = useState(false);
  const [codexModels, setCodexModels] = useState<NormalizedModel[]>([]);
  const [antigravityAccount, setAntigravityAccount] = useState<AntigravityAccountCheck>({ state: 'idle' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Model[]>([]);
  const [existing, setExisting] = useState<Model[]>([]);
  const firstSavedModel = created[0] ?? existing[0] ?? null;
  const { openTest, dialog: testDialog } = useModelTest(firstSavedModel);
  const [copiedCommand, setCopiedCommand] = useState<string | null>(null);
  const [installTool, setInstallTool] = useState<InstallTool | null>(null);
  const [setupHost, setSetupHost] = useState<SetupHost | null>(null);
  const [installOutput, setInstallOutput] = useState<string[]>([]);
  const [installResult, setInstallResult] = useState<'idle' | 'success' | 'error'>('idle');
  const [ollama, setOllama] = useState<OllamaCapability | null>(null);
  const [ollamaLoading, setOllamaLoading] = useState(false);
  const [ollamaChecked, setOllamaChecked] = useState(false);
  const [ollamaPulling, setOllamaPulling] = useState(false);
  const [ollamaProgress, setOllamaProgress] = useState<string[]>([]);
  const sessionRef = useRef(0);
  const capabilityRequestRef = useRef(0);
  const antigravityRequestRef = useRef(0);
  const operationRef = useRef(false);
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open && error) errorRef.current?.focus();
  }, [error, open]);

  // A parent may close/reopen the dialog while a request is pending. The
  // external operation may finish, but its UI result belongs to that session.
  useEffect(() => {
    sessionRef.current += 1;
    operationRef.current = false;
    return () => { sessionRef.current += 1; };
  }, [open]);

  // Every opening starts a fresh session of the wizard.
  useResetOnChange(open, (isOpen) => {
    if (!isOpen) return;
    setStep('welcome');
    setHistory([]);
    setExperience('beginner');
    setKind(null);
    setApiKey('');
    setAzureEndpoint('');
    setAzureDeployment('');
    setAzureApiVersion(AZURE_OPENAI_DEFAULT_API_VERSION);
    setConfirmedLogin(false);
    setCodexModels([]);
    setAntigravityAccount({ state: 'idle' });
    setBusy(false);
    setError(null);
    setCreated([]);
    setExisting([]);
    setCopiedCommand(null);
    setInstallTool(null);
    setInstallOutput([]);
    setInstallResult('idle');
    setOllama(null);
    setOllamaLoading(false);
    setOllamaPulling(false);
    setOllamaChecked(false);
    setOllamaProgress([]);
    setSetupHost(null);
    if (initialSetup) {
      setKind(initialSetup);
      setHistory(['welcome']);
      setStep('setup');
    }
  });

  useEffect(() => {
    if (!open) return;
    let active = true;
    void fetch('/api/setup/ai-cli', { cache: 'no-store' })
      .then(async response => response.ok ? response.json() as Promise<SetupHost> : null)
      .then(host => { if (active) setSetupHost(host); })
      .catch(() => { /* Official instructions remain usable if host detection fails. */ });
    return () => { active = false; };
  }, [open]);

  const loadOllama = useCallback(async () => {
    const session = sessionRef.current;
    const request = ++capabilityRequestRef.current;
    const current = () => session === sessionRef.current && request === capabilityRequestRef.current;
    setOllamaLoading(true);
    setError(null);
    try {
      const response = await fetch('/api/local-models/capability', { cache: 'no-store' });
      if (!response.ok) throw new Error(t('models.wizard.inspectFailed'));
      const capability = await response.json() as OllamaCapability;
      if (current()) setOllama(capability);
    } catch (loadError) {
      if (!current()) return;
      setError(loadError instanceof Error ? loadError.message : t('models.wizard.inspectFailed'));
    } finally {
      if (current()) {
        setOllamaChecked(true);
        setOllamaLoading(false);
      }
    }
  }, [t]);

  // Loads when Antigravity is chosen and after a sign-in or sign-out; never on a timer.
  const loadAntigravityAccount = useCallback(async () => {
    const session = sessionRef.current;
    const request = ++antigravityRequestRef.current;
    const current = () => session === sessionRef.current && request === antigravityRequestRef.current;
    setAntigravityAccount({ state: 'loading' });
    try {
      const models = await modelService.fetchProviderModels('', '', undefined, undefined, 'antigravity-cli', true);
      if (current()) setAntigravityAccount({ state: 'listed', models });
    } catch (loadError) {
      if (current()) setAntigravityAccount({ state: 'failed', error: loadError });
    }
  }, []);

  // Opening on the Antigravity step checks the Google sign-in, as choosing that step does.
  useEffect(() => {
    if (open && initialSetup === 'antigravity-cli') void Promise.resolve().then(loadAntigravityAccount);
  }, [open, initialSetup, loadAntigravityAccount]);

  const go = (next: WizardStep) => {
    setHistory((value) => [...value, step]);
    setStep(next);
    setError(null);
  };

  const back = () => {
    if (operationRef.current) return;
    const previous = history[history.length - 1];
    if (!previous) return;
    setHistory((value) => value.slice(0, -1));
    setStep(previous);
    setError(null);
  };

  const selectSetup = (nextKind: GuidedConnectionKind) => {
    // Installation feedback belongs to the selected setup, just like its key.
    if (nextKind !== kind) {
      setInstallResult('idle');
      setInstallOutput([]);
    }
    setKind(nextKind);
    setConfirmedLogin(false);
    setCodexModels([]);
    // A masked credential from the previous setup must not be saved for a
    // different provider. Back to the same keyed setup keeps the user's input.
    if (nextKind !== kind || nextKind === 'antigravity-cli' || nextKind === 'codex-subscription') setApiKey('');
    go('setup');
    if (nextKind === 'ollama' && !ollamaChecked && !ollamaLoading) void loadOllama();
    if (nextKind === 'antigravity-cli') void loadAntigravityAccount();
  };

  // The "Copied" note shows for 1.6 s.
  useTimeout(() => setCopiedCommand(null), copiedCommand ? 1600 : null, copiedCommand);
  // A freshly installed Ollama gets a moment to start before it is checked.
  const ollamaRecheckLater = useLater();

  const copyCommand = async (command: string) => {
    try {
      await navigator.clipboard.writeText(command);
      setCopiedCommand(command);
    } catch {
      setError(t('models.wizard.copyFailed'));
    }
  };

  const runInstaller = async (tool: InstallTool) => {
    if (!setupHost?.oneClickInstall || operationRef.current) return;
    operationRef.current = true;
    const session = sessionRef.current;
    const current = () => session === sessionRef.current;
    setInstallTool(tool);
    setInstallResult('idle');
    setInstallOutput([]);
    setError(null);
    try {
      const response = await fetch('/api/setup/ai-cli', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error || t('models.wizard.installerStartFailed'));
      }
      let terminalSuccess = false;
      let terminalError = '';
      await readNdjsonStream(response, (event) => {
        if (!current()) return;
        if (event.type === 'stdout' || event.type === 'stderr') {
          setInstallOutput((lines) => [...lines, event.data].slice(-8));
        }
        if (event.type === 'status' && event.message) {
          setInstallOutput((lines) => [...lines, event.message!].slice(-8));
        }
        if (event.type === 'result') {
          terminalSuccess = event.success;
          terminalError = event.error || '';
        }
      });
      if (!current()) return;
      if (!terminalSuccess) throw new Error(terminalError || t('models.wizard.wingetFailed'));
      setInstallResult('success');
      if (tool === 'ollama') ollamaRecheckLater(() => { if (current()) void loadOllama(); }, 1200);
    } catch (installError) {
      if (!current()) return;
      setInstallResult('error');
      setError(installError instanceof Error ? installError.message : t('models.wizard.installFailed'));
    } finally {
      if (current()) {
        operationRef.current = false;
        setInstallTool(null);
      }
    }
  };

  const finish = async (models: Model[], session = sessionRef.current) => {
    const current = () => session === sessionRef.current;
    if (!current()) return;
    operationRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await onCreateModels(models);
      if (!current()) return;
      if (!result.success) throw new Error(result.error || t('models.wizard.createFailed'));
      setCreated(result.created);
      setExisting(result.existing);
      go('success');
    } catch (saveError) {
      if (!current()) return;
      setError(saveError instanceof Error ? saveError.message : t('models.wizard.createFailed'));
    } finally {
      if (current()) {
        operationRef.current = false;
        setBusy(false);
      }
    }
  };

  const finishStandardSetup = async () => {
    if (!kind || kind === 'ollama' || operationRef.current) return;
    const supportsLocalLogin = kind === 'codex-subscription' || kind === 'antigravity-cli';
    const requiresKey = !supportsLocalLogin;
    if (requiresKey && !apiKey.trim()) {
      setError(kind === 'claude-subscription'
        ? t('models.wizard.pasteClaudeToken')
        : t('models.wizard.pasteApiKey'));
      return;
    }
    if (kind === 'codex-subscription' && !confirmedLogin) {
      setError(t('models.wizard.confirmCodexLogin'));
      return;
    }
    if (kind === 'antigravity-cli' && !apiKey.trim()) {
      // The panel's model list is the proof of the sign-in; it is not loaded again.
      if (antigravityAccount.state === 'listed' && antigravityAccount.models.length) {
        await finish(buildGuidedModels({ kind, antigravityModels: antigravityAccount.models }));
      } else {
        setError(antigravityAccountBlocker(t, antigravityAccount));
      }
      return;
    }
    if (kind === 'azure') {
      const endpoint = azureEndpoint.trim();
      if (!endpoint || !azureDeployment.trim() || !azureApiVersion.trim()) {
        setError(t('models.wizard.azure.completeFields'));
        return;
      }
      try {
        if (new URL(endpoint).protocol !== 'https:') throw new Error('https');
      } catch {
        setError(t('models.wizard.azure.endpointInvalid'));
        return;
      }
    }
    if (kind === 'codex-subscription' || kind === 'antigravity-cli') {
      if (kind === 'codex-subscription' && codexModels.length) {
        await finish(buildGuidedModels({ kind, codexModels }));
        return;
      }
      const session = sessionRef.current;
      operationRef.current = true;
      setBusy(true);
      setError(null);
      try {
        const models = await modelService.fetchProviderModels('', '', undefined,
          kind === 'antigravity-cli' ? apiKey.trim() : undefined,
          kind === 'antigravity-cli' ? 'antigravity-cli' : 'codex', true);
        if (session !== sessionRef.current) return;
        if (!models.length) throw new Error(t(kind === 'codex-subscription' ? 'models.wizard.codex.noModels' : 'models.wizard.createFailed'));
        if (kind === 'codex-subscription') {
          setCodexModels(models);
          return;
        }
        await finish(buildGuidedModels({ kind, apiKey, codexModels: models, antigravityModels: models }), session);
      } catch (discoveryError) {
        if (session === sessionRef.current) setError(discoveryError instanceof Error ? discoveryError.message
          : t(kind === 'antigravity-cli' ? 'models.modal.antigravityCli.unavailable' : 'models.wizard.createFailed'));
      } finally {
        if (session === sessionRef.current) { operationRef.current = false; setBusy(false); }
      }
      return;
    }
    await finish(buildGuidedModels({
      kind,
      apiKey,
      azureEndpoint,
      azureDeployment,
      azureApiVersion,
    }));
  };

  const connectOllama = async () => {
    if (operationRef.current) return;
    const session = sessionRef.current;
    const current = () => session === sessionRef.current;
    const modelName = ollama?.suggestedModel || 'llama3.2:3b';
    const alreadyInstalled = ollama?.installedModels?.some((name) => name === modelName);
    if (!ollama?.ollamaReachable) {
      setError(t('models.wizard.startOllama'));
      return;
    }

    if (!alreadyInstalled) {
      operationRef.current = true;
      setOllamaPulling(true);
      setOllamaProgress([]);
      setError(null);
      try {
        const response = await fetch('/api/local-models/pull', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: modelName }),
        });
        if (!response.ok) throw new Error(t('models.wizard.ollamaDownloadStartFailed'));
        let terminalSuccess = false;
        let terminalError = '';
        await readNdjsonStream(response, (event) => {
          if (!current()) return;
          if (event.type === 'stdout' || event.type === 'stderr') {
            setOllamaProgress((lines) => [...lines, event.data].slice(-6));
          }
          if (event.type === 'result') {
            terminalSuccess = event.success;
            terminalError = event.error || '';
          }
        });
        if (!current()) return;
        if (!terminalSuccess) throw new Error(terminalError || t('models.wizard.modelDownloadFailed', { model: modelName }));
        // The download completed independently of saving the FLUJO connection.
        // Keep that confirmation so a failed save can retry without another pull.
        setOllama((capability) => capability && !capability.installedModels.includes(modelName)
          ? { ...capability, installedModels: [...capability.installedModels, modelName] }
          : capability);
      } catch (pullError) {
        if (!current()) return;
        operationRef.current = false;
        setError(pullError instanceof Error ? pullError.message : t('models.wizard.downloadFailed'));
        setOllamaPulling(false);
        return;
      }
      setOllamaPulling(false);
    }

    if (!current()) return;
    await finish(buildGuidedModels({
      kind: 'ollama',
      ollamaModel: modelName,
      ollamaUrl: ollama?.ollamaUrl,
    }), session);
  };

  const verbose = experience === 'beginner';
  const progress = Math.min(96, step === 'welcome' ? 8 : step === 'success' ? 100 : 22 + history.length * 15);
  const setup = kind && kind !== 'ollama' ? setupCopy[kind] : null;
  const antigravityModels = antigravityAccount.state === 'listed' ? antigravityAccount.models : undefined;
  const antigravityStatus: AntigravityAccountStatus = antigravityAccount.state === 'failed'
    ? { kind: 'failed', error: antigravityAccount.error }
    : antigravityModels?.length ? { kind: 'signed_in' }
      : antigravityModels ? { kind: 'failed', error: undefined } : { kind: 'loading' };
  const bundleNames = useMemo(
    () => kind === 'azure'
      ? [`Azure ${azureDeployment.trim() || 'OpenAI deployment'}`]
      : kind === 'codex-subscription' ? codexModels.map(model => model.name)
      : kind === 'antigravity-cli' && !apiKey.trim() && antigravityModels?.length
        ? buildGuidedModels({ kind, antigravityModels }).map(model => model.displayName || model.name)
      : kind ? guidedBundleNames(kind, apiKey) : [],
    [azureDeployment, kind, apiKey, codexModels, antigravityModels],
  );
  const ollamaModel = ollama?.suggestedModel || 'llama3.2:3b';
  const ollamaInstalled = Boolean(ollama?.installedModels?.includes(ollamaModel));

  const installerPanel = (tool: InstallTool, windowsCommand?: string, authCommand?: string) => {
    const oneClickInstall = setupHost?.oneClickInstall;
    const installCommand = oneClickInstall ? windowsCommand
      : setupHost && setupHost.installMode !== 'container' && tool !== 'ollama'
        ? `npm install -g ${tool === 'claude' ? '@anthropic-ai/claude-code' : '@openai/codex'}`
        : null;
    const documentationUrl = tool === 'claude' ? 'https://code.claude.com/docs/en/setup'
      : tool === 'codex' ? 'https://github.com/openai/codex#installation'
        : `https://ollama.com/download${setupHost?.platform === 'darwin' ? '/mac' : setupHost?.platform === 'linux' ? '/linux' : ''}`;
    return <Stack spacing={1.1}>
      <Alert severity="info">
        {setupHost?.installMode === 'container' ? t('models.wizard.containerSetup')
          : setupHost ? t('models.wizard.serverSetup', { platform: setupHost.platform === 'win32' ? 'Windows' : setupHost.platform === 'darwin' ? 'macOS' : setupHost.platform === 'linux' ? 'Linux' : setupHost.platform })
            : t('models.wizard.unknownHostSetup')}
      </Alert>
      {installCommand && <CommandRow command={installCommand} copied={copiedCommand === installCommand} onCopy={() => void copyCommand(installCommand)} />}
      {oneClickInstall && <Button
        variant="outlined"
        startIcon={installTool === tool ? <CircularProgress size={17} /> : <DownloadRoundedIcon />}
        disabled={Boolean(installTool)}
        onClick={() => void runInstaller(tool)}
        sx={{ alignSelf: 'flex-start' }}
      >
        {installTool === tool ? t('models.wizard.installing') : t('models.wizard.installWinget')}
      </Button>}
      <Button href={documentationUrl} target="_blank" rel="noreferrer" startIcon={<OpenInNewRoundedIcon />} sx={{ alignSelf: 'flex-start' }}>
        {t('models.wizard.installationInstructions')}
      </Button>
      {authCommand ? (
        <CommandRow command={authCommand} copied={copiedCommand === authCommand} onCopy={() => void copyCommand(authCommand)} />
      ) : null}
      {installResult === 'success' ? <Alert severity="success">{t('models.wizard.installedContinue')}</Alert> : null}
      {installOutput.length ? (
        <Box component="pre" sx={{ m: 0, p: 1.4, maxHeight: 110, overflow: 'auto', borderRadius: 2, bgcolor: alpha(theme.palette.common.black, theme.palette.mode === 'dark' ? 0.3 : 0.06), color: 'text.secondary', whiteSpace: 'pre-wrap', fontSize: 11 }}>
          {installOutput.join('\n')}
        </Box>
      ) : null}
    </Stack>;
  };

  const renderBody = () => {
    if (step === 'welcome') {
      return (
        <>
          <Chip icon={<AutoAwesomeRoundedIcon />} label={t('models.wizard.twoMinuteSetup')} color="primary" variant="outlined" sx={{ mb: 2 }} />
          <Typography variant="h4" component="h2" id={titleId} tabIndex={-1}>{t('models.wizard.welcomeTitle')}</Typography>
          <Typography variant="body1" color="text.secondary" sx={{ mt: 1, mb: 3, maxWidth: 680 }}>
            {t('models.wizard.welcomeQuestion')}
          </Typography>
          <SubscriptionShortcuts onUseModel={model => finish([model])} onOpenSetup={selectSetup} onModelsAdded={onModelsAdded} />
          <ChoiceGrid>
            <OptionCard icon={SchoolRoundedIcon} title={t('models.wizard.noIdea')} description={t('models.wizard.noIdeaDescription')} badge={t('models.wizard.gentleGuide')} onClick={() => { setExperience('beginner'); go('budget'); }} />
            <OptionCard icon={BoltRoundedIcon} title={t('models.wizard.knowABit')} description={t('models.wizard.knowABitDescription')} onClick={() => { setExperience('familiar'); go('budget'); }} />
            <OptionCard icon={TuneRoundedIcon} title={t('models.wizard.expert')} description={t('models.wizard.expertDescription')} onClick={onManualCreation} />
          </ChoiceGrid>
        </>
      );
    }

    if (step === 'budget') {
      return (
        <>
          <Typography variant="overline" color="primary.main">{t('models.wizard.firstThings')}</Typography>
          <Typography variant="h4" component="h2" id={titleId} tabIndex={-1}>{t('models.wizard.budgetTitle')}</Typography>
          {verbose ? (
            <Typography variant="body1" color="text.secondary" sx={{ mt: 1, mb: 3, maxWidth: 700 }}>
              {t('models.wizard.budgetVerbose')}
            </Typography>
          ) : <Typography color="text.secondary" sx={{ mt: 1, mb: 3 }}>{t('models.wizard.budgetBrief')}</Typography>}
          <ChoiceGrid>
            <OptionCard icon={SavingsRoundedIcon} title={t('models.wizard.startFree')} description={t('models.wizard.startFreeDescription')} badge={t('models.wizard.startHere')} onClick={() => go('location')} />
            <OptionCard icon={WorkspacePremiumRoundedIcon} title={t('models.wizard.alreadySubscribe')} description={t('models.wizard.alreadySubscribeDescription')} onClick={() => go('subscription-provider')} />
            <OptionCard icon={CreditCardRoundedIcon} title={t('models.wizard.payNoSubscription')} description={t('models.wizard.payNoSubscriptionDescription')} onClick={() => go('paid-provider')} />
          </ChoiceGrid>
        </>
      );
    }

    if (step === 'location') {
      return (
        <>
          <Typography variant="overline" color="primary.main">{t('models.wizard.freeRoute')}</Typography>
          <Typography variant="h4" component="h2" id={titleId} tabIndex={-1}>{t('models.wizard.locationTitle')}</Typography>
          <Typography color="text.secondary" sx={{ mt: 1, mb: 3 }}>
            {verbose
              ? t('models.wizard.locationVerbose')
              : t('models.wizard.locationBrief')}
          </Typography>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1.5 }}>
            <OptionCard icon={CloudQueueRoundedIcon} title={t('models.wizard.online')} description={t('models.wizard.onlineDescription')} badge={t('models.wizard.easy')} onClick={() => go('free-provider')} />
            <OptionCard icon={ComputerRoundedIcon} title={t('models.wizard.offline')} description={t('models.wizard.offlineDescription')} badge={t('models.wizard.private')} onClick={() => selectSetup('ollama')} />
          </Box>
        </>
      );
    }

    if (step === 'free-provider') {
      return (
        <>
          <Typography variant="overline" color="primary.main">{t('models.wizard.copy.freeOnline')}</Typography>
          <Typography variant="h4" component="h2" id={titleId} tabIndex={-1}>{t('models.wizard.chooseGateway')}</Typography>
          <Typography color="text.secondary" sx={{ mt: 1, mb: 3 }}>
            {verbose ? t('models.wizard.freeGatewayVerbose') : t('models.wizard.freeGatewayBrief')}
          </Typography>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1.5 }}>
            <OptionCard icon={RocketLaunchRoundedIcon} title="OpenRouter" description={t('models.wizard.openrouterFreeDescription')} badge={t('models.wizard.recommended')} onClick={() => selectSetup('openrouter-free')} />
            <OptionCard icon={CloudQueueRoundedIcon} title="Requesty" description={t('models.wizard.requestyFreeDescription')} onClick={() => selectSetup('requesty-free')} />
            <OptionCard icon={TerminalRoundedIcon} title="Antigravity CLI" description={t('models.wizard.antigravityCliDescription')} onClick={() => selectSetup('antigravity-cli')} />
          </Box>
        </>
      );
    }

    if (step === 'subscription-provider') {
      return (
        <>
          <Typography variant="overline" color="primary.main">{t('models.wizard.useExisting')}</Typography>
          <Typography variant="h4" component="h2" id={titleId} tabIndex={-1}>{t('models.wizard.whichService')}</Typography>
          <Typography color="text.secondary" sx={{ mt: 1, mb: 3 }}>
            {verbose ? t('models.wizard.subscriptionVerbose') : t('models.wizard.subscriptionBrief')}
          </Typography>
          <ChoiceGrid>
            <OptionCard icon={SmartToyRoundedIcon} title="Claude" description={t('models.wizard.claudeDescription')} onClick={() => selectSetup('claude-subscription')} />
            <OptionCard icon={TerminalRoundedIcon} title="ChatGPT / Codex" description={t('models.wizard.codexDescription')} badge={t('models.wizard.noKeyPaste')} onClick={() => selectSetup('codex-subscription')} />
            <OptionCard icon={TerminalRoundedIcon} title="Antigravity CLI" description={t('models.wizard.antigravityCliDescription')} onClick={() => selectSetup('antigravity-cli')} />
            <OptionCard icon={AutoAwesomeRoundedIcon} title={t('models.wizard.geminiNative')} description={t('models.wizard.geminiDescription')} onClick={() => selectSetup('gemini-native')} />
          </ChoiceGrid>
        </>
      );
    }

    if (step === 'paid-provider') {
      return (
        <>
          <Typography variant="overline" color="primary.main">{t('models.wizard.payUsage')}</Typography>
          <Typography variant="h4" component="h2" id={titleId} tabIndex={-1}>{t('models.wizard.chooseModelGateway')}</Typography>
          <Typography color="text.secondary" sx={{ mt: 1, mb: 3 }}>
            {verbose ? t('models.wizard.paidVerbose') : t('models.wizard.paidBrief')}
          </Typography>
          <ChoiceGrid>
            <OptionCard icon={RocketLaunchRoundedIcon} title="OpenRouter" description={t('models.wizard.openrouterPaidDescription')} badge={t('models.wizard.recommended')} onClick={() => selectSetup('openrouter-paid')} />
            <OptionCard icon={CloudQueueRoundedIcon} title="Requesty" description={t('models.wizard.requestyPaidDescription')} onClick={() => selectSetup('requesty-paid')} />
            <OptionCard icon={CloudQueueRoundedIcon} title="Azure OpenAI" description={t('models.wizard.azureDescription')} onClick={() => selectSetup('azure')} />
            <OptionCard icon={TerminalRoundedIcon} title="Antigravity CLI" description={t('models.wizard.antigravityCliDescription')} onClick={() => selectSetup('antigravity-cli')} />
          </ChoiceGrid>
        </>
      );
    }

    if (step === 'setup' && kind === 'ollama') {
      return (
        <>
          <Typography variant="overline" color="primary.main">{t('models.wizard.freeOffline')}</Typography>
          <Typography variant="h4" component="h2" id={titleId} tabIndex={-1}>{t('models.wizard.ollamaTitle')}</Typography>
          <Typography color="text.secondary" sx={{ mt: 1, mb: 2.5 }}>
            {t('models.wizard.ollamaDescription')}
          </Typography>
          {ollamaLoading ? <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, py: 3 }}><CircularProgress size={22} /><Typography>{t('models.wizard.checkingOllama')}</Typography></Box> : null}
          {!ollamaLoading && ollama ? (
            <Paper variant="outlined" sx={{ p: 2, mb: 2, borderRadius: 3 }}>
              <Stack direction={{ xs: 'column', sm: 'row' }} sx={{ justifyContent: "space-between" }} spacing={1.5}>
                <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  <Typography variant="subtitle1" sx={{ fontWeight: 720 }}>{t('models.wizard.recommendedModel', { model: ollamaModel })}</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {ollama.ollamaReachable
                      ? ollamaInstalled ? t('models.wizard.ollamaInstalled') : t('models.wizard.ollamaCanDownload')
                      : t('models.wizard.ollamaNotRunningHelp')}
                  </Typography>
                </Box>
                <Chip color={ollama.ollamaReachable ? 'success' : 'warning'} label={ollama.ollamaReachable ? t('models.wizard.ollamaReady') : t('models.wizard.notRunning')} />
              </Stack>
            </Paper>
          ) : null}
          {!ollamaLoading && !ollama?.ollamaReachable ? (
            <Box sx={{ mb: 2 }}>
              {installerPanel('ollama', 'winget install --id Ollama.Ollama -e --source winget')}
              <Button startIcon={<ActionIcon.Refresh />} onClick={() => void loadOllama()} disabled={ollamaLoading || Boolean(installTool)} sx={{ mt: 1 }}>
                {t('models.wizard.checkAgain')}
              </Button>
            </Box>
          ) : null}
          <Box sx={{ mb: 2.5 }}>
            <ServerAddressField
              name="FLUJO_OLLAMA_URL"
              label={t('models.wizard.ollamaAddress')}
              help={t('models.wizard.ollamaAddressHelp')}
              placeholder="http://localhost:11434"
              onSaved={() => void loadOllama()}
            />
          </Box>
          {ollamaPulling ? (
            <Box sx={{ my: 2 }}>
              <LinearProgress />
              <Typography variant="body2" sx={{ mt: 1 }}>{t('models.wizard.downloading', { model: ollamaModel })}</Typography>
              {ollamaProgress.length ? <Typography component="pre" variant="caption" color="text.secondary" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 160, overflowY: 'auto' }}>{ollamaProgress.join('\n')}</Typography> : null}
            </Box>
          ) : null}
          <Button
            variant="contained"
            size="large"
            startIcon={busy || ollamaPulling ? <CircularProgress size={18} color="inherit" /> : ollamaInstalled ? <AutoAwesomeRoundedIcon /> : <DownloadRoundedIcon />}
            onClick={() => void connectOllama()}
            disabled={!ollama?.ollamaReachable || busy || ollamaPulling}
            sx={{ width: { xs: '100%', sm: 'auto' }, minHeight: 48, overflowWrap: 'anywhere' }}
          >
            {ollamaInstalled ? t('models.wizard.connectModel', { model: ollamaModel }) : t('models.wizard.downloadConnect', { model: ollamaModel })}
          </Button>
        </>
      );
    }

    if (step === 'setup' && kind && setup) {
      const isClaude = kind === 'claude-subscription';
      const isCodex = kind === 'codex-subscription';
      const isAntigravityCli = kind === 'antigravity-cli';
      const isAzure = kind === 'azure';
      return (
        <>
          <Typography variant="overline" color="primary.main">{t(setup.eyebrow)}</Typography>
          <Typography variant="h4" component="h2" id={titleId} tabIndex={-1}>{t(setup.title)}</Typography>
          <Typography color="text.secondary" sx={{ mt: 1, mb: 2.2, maxWidth: 720 }}>{t(setup.summary)}</Typography>

          {isAntigravityCli ? (
            <Box sx={{ mb: 2 }}>
              <TextField
                fullWidth
                type="password"
                autoComplete="off"
                label={t('models.wizard.gemini.key')}
                value={apiKey}
                onChange={(event) => { setApiKey(event.target.value); setError(null); }}
                slotProps={{ input: { startAdornment: <KeyRoundedIcon color="action" sx={{ mr: 1 }} /> } }}
                helperText={t('models.wizard.antigravityCli.keyHelp')}
              />
              <Button href="https://antigravity.google/docs/plans/" target="_blank" rel="noreferrer" startIcon={<OpenInNewRoundedIcon />} sx={{ mt: 1 }}>
                {t('models.wizard.antigravityCli.supportedAccounts')}
              </Button>
            </Box>
          ) : null}

          {isClaude ? (
            <Box sx={{ mb: 2 }}>
              <Typography variant="subtitle2" sx={{ mb: 1 }}>{t('models.wizard.installClaude')}</Typography>
              {installerPanel('claude', 'winget install --id Anthropic.ClaudeCode -e --source winget', 'claude setup-token')}
            </Box>
          ) : null}
          {isCodex ? (
            <Box sx={{ mb: 2 }}>
              {setupHost?.codex?.bundled && setupHost.codex.loginCommand ? <Stack spacing={1.1}>
                <Alert severity="info">{t('models.wizard.codex.bundled')}</Alert>
                <CommandRow command={setupHost.codex.loginCommand} copied={copiedCommand === setupHost.codex.loginCommand}
                  onCopy={() => void copyCommand(setupHost.codex!.loginCommand!)} />
              </Stack> : <>
                <Typography variant="subtitle2" sx={{ mb: 1 }}>{t('models.wizard.installCodex')}</Typography>
                {installerPanel('codex', 'winget install --id OpenAI.Codex -e --source winget', 'codex login')}
              </>}
              <FormControlLabel
                sx={{ mt: 1 }}
                control={<Checkbox checked={confirmedLogin} onChange={(event) => { setConfirmedLogin(event.target.checked); setCodexModels([]); }} />}
                label={t('models.wizard.codexLoginComplete')}
              />
            </Box>
          ) : null}
          {isAntigravityCli && !apiKey.trim() ? (
            <Box sx={{ mb: 2 }}>
              <AntigravitySignInPanel status={antigravityStatus} onChanged={() => void loadAntigravityAccount()} />
            </Box>
          ) : null}

          {setup.accountUrl ? (
            <Button href={setup.accountUrl} target="_blank" rel="noreferrer" variant="outlined" startIcon={<OpenInNewRoundedIcon />} sx={{ mb: 2 }}>
              {setup.accountLabel ? t(setup.accountLabel) : null}
            </Button>
          ) : null}

          {isAzure ? (
            <Stack spacing={1.2} sx={{ mb: 1 }}>
              <TextField
                fullWidth
                required
                label={t('models.wizard.azure.endpoint')}
                placeholder="https://your-resource.openai.azure.com"
                value={azureEndpoint}
                onChange={(event) => { setAzureEndpoint(event.target.value); setError(null); }}
                helperText={t('models.wizard.azure.endpointHelp')}
              />
              <TextField
                fullWidth
                required
                label={t('models.wizard.azure.deployment')}
                value={azureDeployment}
                onChange={(event) => { setAzureDeployment(event.target.value); setError(null); }}
                helperText={t('models.wizard.azure.deploymentHelp')}
              />
              <TextField
                fullWidth
                required
                label={t('models.wizard.azure.apiVersion')}
                value={azureApiVersion}
                onChange={(event) => { setAzureApiVersion(event.target.value); setError(null); }}
                helperText={t('models.wizard.azure.apiVersionHelp')}
              />
            </Stack>
          ) : null}

          {!isCodex && !isAntigravityCli ? (
            <TextField
              fullWidth
              type="password"
              autoComplete="off"
              label={`${isClaude ? '2. ' : ''}${setup.keyLabel ? t(setup.keyLabel) : ''}`}
              value={apiKey}
              onChange={(event) => { setApiKey(event.target.value); setError(null); }}
              slotProps={{ input: { startAdornment: <KeyRoundedIcon color="action" sx={{ mr: 1 }} /> } }}
              helperText={t('models.wizard.keyStorageHelp')}
              sx={{ mb: 2 }}
            />
          ) : null}

          <Alert severity="info" sx={{ mb: 2 }}>{t(setup.note)}</Alert>
          {(!isCodex || codexModels.length > 0) && <Typography variant="subtitle2" sx={{ mb: 1 }}>{t('models.wizard.willAdd')}</Typography>}
          {!isCodex && (!isAntigravityCli || apiKey.trim()) && <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>{t('models.wizard.existingCredentialUpdate')}</Typography>}
          <Stack direction="row" sx={{ gap: 0.8, flexWrap: "wrap",  mb: 2.5 }}>
            {bundleNames.map((name) => <Chip key={name} label={name} variant="outlined" />)}
          </Stack>
          {isAntigravityCli && <Typography color="text.secondary" sx={{ mb: 2 }}>{t('models.modal.antigravityCli.catalogHelp')}</Typography>}
          <Button
            variant="contained"
            size="large"
            startIcon={busy ? <CircularProgress size={18} color="inherit" /> : <AutoAwesomeRoundedIcon />}
            onClick={() => void finishStandardSetup()}
            disabled={busy || Boolean(installTool)}
          >
            {isAntigravityCli ? t('models.wizard.antigravityCli.connect')
              : isCodex && !codexModels.length ? t('models.wizard.codex.discover') : tp('models.wizard.createModels', bundleNames.length)}
          </Button>
        </>
      );
    }

    if (step === 'success') {
      const allNames = [...created, ...existing].map((model) => model.displayName || model.name);
      return (
        <Box sx={{ textAlign: 'center', py: 2 }}>
          <Box data-setup-decoration sx={{ width: 78, height: 78, mx: 'auto', mb: 2, display: 'grid', placeItems: 'center', borderRadius: '50%', color: 'success.main', bgcolor: alpha(theme.palette.success.main, 0.13), animation: `${pop} 520ms cubic-bezier(.2,.8,.2,1) both` }}>
            <CheckCircleRoundedIcon sx={{ fontSize: 47 }} />
          </Box>
          <Typography variant="h4" component="h2" id={titleId} tabIndex={-1}>{t('models.wizard.successTitle')}</Typography>
          <Alert severity="info" sx={{ mt: 2, textAlign: 'left' }}>{t('models.wizard.unverifiedSaved')}</Alert>
          <Typography color="text.secondary" sx={{ mt: 1, mb: 2.2 }}>
            {created.length ? tp('models.wizard.created', created.length) : t('models.wizard.alreadyMatched')}
            {existing.length ? ` ${tp('models.wizard.kept', existing.length)}` : ''}
          </Typography>
          <Stack direction="row" sx={{ gap: 0.8, justifyContent: "center", flexWrap: "wrap",  mb: 3 }}>
            {allNames.map((name) => <Chip icon={<SmartToyRoundedIcon />} key={name} label={name} color="primary" variant="outlined" />)}
          </Stack>
          <Stack direction="row" sx={{ gap: 1.5, justifyContent: 'center', flexWrap: 'wrap' }}>
            {firstSavedModel && (
              <Button variant="outlined" size="large" startIcon={<ScienceRoundedIcon />} onClick={openTest}>
                {t('models.wizard.testNow', { model: firstSavedModel.displayName || firstSavedModel.name })}
              </Button>
            )}
            <Button variant="contained" size="large" onClick={onClose}>{t('models.wizard.seeModels')}</Button>
          </Stack>
        </Box>
      );
    }

    return null;
  };

  return (
    <>
    <Dialog open={open} onClose={busy || ollamaPulling || installTool ? undefined : onClose} fullWidth maxWidth="md" aria-labelledby={titleId}>
      <DialogContent
        data-tour="ai-setup-wizard"
        sx={{ position: 'relative', minHeight: { xs: 560, sm: 590 }, p: { xs: 2.2, sm: 4 }, overflowX: 'hidden', overflowY: 'auto', '& .MuiButton-root': { minHeight: 44 }, '& .MuiIconButton-root': { width: 44, height: 44 }, '@media (prefers-reduced-motion: reduce)': { '& [data-setup-decoration]': { animation: 'none' } } }}
      >
        <Box aria-hidden data-setup-decoration sx={{ position: 'absolute', width: 220, height: 220, borderRadius: '50%', top: -120, right: -70, bgcolor: alpha(theme.palette.secondary.main, 0.12), filter: 'blur(1px)', animation: `${drift} 6s ease-in-out infinite` }} />
        <Box aria-hidden data-setup-decoration sx={{ position: 'absolute', width: 150, height: 150, borderRadius: 5, bottom: -100, left: -70, bgcolor: alpha(theme.palette.primary.main, 0.1), transform: 'rotate(24deg)', animation: `${drift} 7s ease-in-out -2s infinite` }} />

        <Box sx={{ position: 'relative', zIndex: 1 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2 }}>
            {history.length && step !== 'success' ? (
              <IconButton onClick={back} disabled={busy || ollamaPulling || Boolean(installTool)} aria-label={t('models.wizard.backAria')}><ArrowBackRoundedIcon /></IconButton>
            ) : <Box sx={{ width: 40 }} />}
            <Box sx={{ flex: 1 }}>
              <LinearProgress variant="determinate" value={progress} aria-label={t('models.wizard.progressAria')} />
            </Box>
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
              <AskFlujoButton />
              <BugReportButton variant="icon" />
              <IconButton onClick={onClose} aria-label={t('models.wizard.closeAria')} disabled={busy || ollamaPulling || Boolean(installTool)}><CloseRoundedIcon /></IconButton>
            </Box>
          </Box>

          {error ? <Alert ref={errorRef} tabIndex={-1} severity="error" onClose={() => setError(null)} sx={{ mb: 2 }}>{error}</Alert> : null}
          <Box
            key={step}
            ref={stepContentRef}
            sx={{
              animation: `${arrive} 260ms ease-out both`,
              '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
            }}
          >
            {renderBody()}
          </Box>
        </Box>
      </DialogContent>
    </Dialog>
    {testDialog}
    </>
  );
}
