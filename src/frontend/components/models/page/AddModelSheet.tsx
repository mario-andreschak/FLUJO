'use client';

import { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import { v4 as uuid } from 'uuid';
import { useConnectionTitle, type Connection } from '@/frontend/chat/setup/connections';
import { ConnectMenu, ConnectPage } from '@/frontend/chat/setup/ConnectPages';
import { FoundHere } from '@/frontend/chat/setup/FoundHere';
import { signingInAgain } from '@/frontend/chat/setup/connecting';
import { SetupServicesContext, useSetupServices } from '@/frontend/chat/setup/services';
import { SheetPages, useSheetPages } from '@/frontend/chat/setup/sheetPages';
import { ConnectFailed } from '@/frontend/chat/setup/Failed';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import type { Reading } from '@/frontend/hooks/useReading';
import { Field, ItemRow, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { modelService } from '@/frontend/services/model';
import type { Model } from '@/shared/types/model';
import { changedModel, type ModelChanges } from '@/shared/types/model/changes';
import type { DetectedSubscription } from '@/shared/types/model/subscriptions';
import { useConnectionDrafts } from './useConnectionDrafts';
import ConnectionForm from './ConnectionForm';
import { connectionOf } from '@/shared/types/model/connection';
import { nameOfModel } from './modelOrder';

export type AddPage = 'menu' | 'other' | Connection;

/** The addresses other pages link to: `/models?add=1&setup=claude-subscription`. */
const SETUPS: Record<string, AddPage> = {
  'claude-subscription': 'claude', 'codex-subscription': 'chatgpt', 'antigravity-cli': 'antigravity',
};

export function addPageOf(add: string | null, setup: string | null): AddPage | undefined {
  if (add === 'manual') return 'other';
  return add === null ? undefined : SETUPS[setup ?? ''] ?? 'menu';
}

const SIGN_INS = { claude: 'claude', chatgpt: 'chatgpt', antigravity: 'google' } as const;

/** Whether this way to add an AI is the sign-in of the plan `model` uses, so it signs that one in again. */
export function isSignInOf(at: AddPage | undefined, model: Model): boolean {
  const connection = connectionOf(model);
  return connection.kind === 'plan' && at !== undefined && at in SIGN_INS && SIGN_INS[at as keyof typeof SIGN_INS] === connection.plan;
}

const PLAN_OF = { 'claude-subscription': 'claude', codex: 'chatgpt', 'antigravity-cli': 'google' } as const;

/** The place of an AI that is not connected yet among the connections as typed. */
const NEW = 'new';

const blank = (): Model => ({ id: uuid(), name: '', ApiKey: '', provider: 'openai', adapter: 'openai-responses', baseUrl: 'https://api.openai.com/v1' });

/** Any other service: its address, a key and the model. */
function OtherWay({ onAdded }: { onAdded: (id: string) => void }) {
  const { t } = useI18n();
  const [model] = useState(blank);
  const [name, setName] = useState('');
  const { drafts, setDraft } = useConnectionDrafts();
  const connect = async (changes: ModelChanges) => {
    const wanted = changedModel(model, changes);
    const answer = await modelService.addModel({ ...wanted, displayName: name.trim() || wanted.name });
    if (!answer.success || !answer.model) return answer.error ?? '';
    onAdded(answer.model.id);
    return undefined;
  };
  return (
    <Stack spacing={2}>
      <Field name="displayName" label={t('aiModels.name.label')} help={t('aiModels.add.nameHelp')} value={name} onChange={event => setName(event.target.value)} />
      <ConnectionForm model={model} isNew draft={drafts[NEW]} onDraft={draft => setDraft(NEW, draft)} onSave={connect} />
    </Stack>
  );
}

function Ways({ at, found, models, onAdded }: {
  at: AddPage;
  found: Reading<DetectedSubscription[]>;
  models: readonly Model[];
  onAdded: (id: string) => void;
}) {
  const { t } = useI18n();
  const { connectInOrder } = useSetupServices();
  const connecting = useDoing();
  const connectionTitle = useConnectionTitle();
  const pages = useSheetPages<AddPage>(at === 'menu' ? ['menu'] : ['menu', at]);
  const titleOf = (page: AddPage) => page === 'menu' ? t('aiModels.add') : page === 'other' ? t('chat.connect.otherWays') : connectionTitle(page);
  const plans = new Set(models.map(model => connectionOf(model)).map(connection => connection.kind === 'plan' ? connection.plan : undefined));
  const isNew = ({ provider }: DetectedSubscription) => !plans.has(PLAN_OF[provider]);
  const newHere = found.value?.filter(isNew);
  const [first, then] = models.filter(model => !model.fallbackPolicy);

  return (
    <SheetPages of={pages} titleOf={titleOf}>
      {page => {
        if (page === 'other') return <OtherWay onAdded={onAdded} />;
        if (page !== 'menu') return <ConnectPage connection={page} onOpen={pages.open} onConnected={({ id }) => onAdded(id)} />;
        return (
          <Stack data-tour="ai-setup-wizard" spacing={2.5}>
            {newHere?.length || !found.value ? (
              <section aria-label={t('aiModels.add.foundHere')}>
                <Typography component="h3" variant="body2" color="textSecondary" sx={{ px: 1, mb: 1 }}>{t('aiModels.add.foundHere')}</Typography>
                <FoundHere found={{ ...found, value: newHere }} onUse={({ id }) => onAdded(id)} onConnect={pages.open} />
              </section>
            ) : null}
            <ConnectMenu onOpen={pages.open} onOtherWay={() => pages.open('other')} />
            {first && then && (
              <section aria-label={t('aiModels.add.together')}>
                <Typography component="h3" variant="body2" color="textSecondary" sx={{ px: 1 }}>{t('aiModels.add.together')}</Typography>
                <ItemRow
                  primary={t('aiModels.add.order')}
                  secondary={t('aiModels.add.orderAbout', { first: nameOfModel(first), then: nameOfModel(then) })}
                  trailing={<ChevronRightRounded fontSize="small" />}
                  onSelect={() => void connecting.run(() => connectInOrder([first, then]), ({ id }) => onAdded(id))}
                />
                <ConnectFailed reason={connecting.failed} />
              </section>
            )}
          </Stack>
        );
      }}
    </SheetPages>
  );
}

function SignInAgain({ at, model, onDone }: { at: Connection; model: Model; onDone: () => void }) {
  const services = useSetupServices();
  const [again] = useState(() => ({ ...services, ...signingInAgain(model) }));
  return (
    <SetupServicesContext.Provider value={again}>
      <ConnectPage connection={at} isAgain onConnected={onDone} />
    </SetupServicesContext.Provider>
  );
}

/** Every way to add an AI: what is on this computer first, then the well-known ones, then any other. */
export default function AddModelSheet({ at, signsIn, onClose, onSignedIn, ...ways }: {
  /** Closed when missing. */
  at: AddPage | undefined;
  /** This AI is signed in again, and none is added. */
  signsIn?: Model;
  onClose: () => void;
  onSignedIn: () => void;
  found: Reading<DetectedSubscription[]>;
  models: readonly Model[];
  onAdded: (id: string) => void;
}) {
  const { t } = useI18n();
  return (
    <Sheet open={at !== undefined} title={t(signsIn ? 'aiModels.repair.signedOut' : 'aiModels.add')} onClose={onClose}>
      {signsIn && at !== undefined && <SignInAgain at={at as Connection} model={signsIn} onDone={onSignedIn} />}
      {!signsIn && at !== undefined && <Ways key={at} at={at} {...ways} />}
    </Sheet>
  );
}
