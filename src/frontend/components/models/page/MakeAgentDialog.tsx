'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { v4 as uuidv4 } from 'uuid';
import { Typography } from '@mui/material';
import { AppsChooser, ToolsChooser } from '@/frontend/chat/setup/AppsChooser';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useSetupServices } from '@/frontend/chat/setup/services';
import { SheetPages, useSheetPages } from '@/frontend/chat/setup/sheetPages';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { Field, MainButton, Sheet } from '@/frontend/components/ui';
import styles from '@/frontend/chat/setup/Setup.module.css';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { navigateWorkspaceRoute } from '@/frontend/utils/workspaceNavigation';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Model } from '@/shared/types/model';
import { nameOfModel } from './modelOrder';

type NamedModel = Pick<Model, 'id' | 'name' | 'displayName'>;

/** `null` is the page of the agent, everything else the tools of one app. */
type Page = { server: string; name: string } | null;

/** An agent that starts with this AI and the apps the person picks. */
export default function MakeAgentDialog({ model, onClose }: { model: NamedModel; onClose: () => void }) {
  const { t } = useI18n();
  const router = useRouter();
  const { saveAsAgent } = useSetupServices();
  const [creationId] = useState(() => uuidv4());
  const [name, setName] = useState(() => t('aiModels.agentName', { name: nameOfModel(model) }));
  const [instructions, setInstructions] = useState('');
  const [apps, setApps] = useState<ChatSetup['apps']>([]);
  const [isAsked, setIsAsked] = useState(false);
  const saving = useDoing();
  const pages = useSheetPages<Page>([null]);

  const save = () => {
    setIsAsked(true);
    if (!name.trim() || saving.isBusy) return;
    const answerer = { kind: 'ai' as const, id: model.id, name: nameOfModel(model) };
    void saving.run(
      () => saveAsAgent(creationId, name.trim(), { answerer, apps, instructions: instructions.trim() }),
      ({ id }) => {
        onClose();
        navigateWorkspaceRoute(router, withWorkspaceUrl(magicLinkPath({ kind: 'flow-editor', id, extra: { authoringMode: 'advanced' } })));
      },
    );
  };

  return (
    <Sheet open title={t('models.agent.title')} onClose={onClose}>
      <SheetPages of={pages} titleOf={page => page?.name ?? t('models.agent.title')}>
        {page => page ? <ToolsChooser server={page.server} apps={apps} onChange={setApps} /> : (
          <form className={styles.sheet} onSubmit={event => { event.preventDefault(); save(); }}>
            <Typography color="textSecondary">{t('models.agent.help', { name: nameOfModel(model) })}</Typography>
            <Field
              label={t('chat.setup.agentName')}
              error={isAsked && !name.trim() ? t('chat.connect.missing') : undefined}
              value={name}
              onChange={event => setName(event.target.value)}
              slotProps={{ htmlInput: { maxLength: 160 } }}
            />
            <Field
              multiline
              minRows={3}
              label={t('chat.setup.instructions')}
              placeholder={t('chat.setup.instructionsExample')}
              value={instructions}
              onChange={event => setInstructions(event.target.value)}
              slotProps={{ htmlInput: { maxLength: 20_000 } }}
            />
            <section aria-label={t('chat.setup.apps')} className={styles.part}>
              <Typography component="h3" className={styles.label}>{t('chat.setup.apps')}</Typography>
              <AppsChooser apps={apps} help={t('models.agent.appsHelp')} onChange={setApps} onTools={pages.open} />
            </section>
            <Failed reason={saving.failed}>{t('chat.setup.agentNotSaved')}</Failed>
            <div className={styles.actions}>
              <MainButton type="submit" loading={saving.isBusy}>{t('models.agent.saveAndOpen')}</MainButton>
            </div>
          </form>
        )}
      </SheetPages>
    </Sheet>
  );
}
