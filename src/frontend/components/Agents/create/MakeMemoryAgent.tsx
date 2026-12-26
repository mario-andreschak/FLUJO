'use client';

import { useRef, useState } from 'react';
import { MenuItem, Stack, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { Loaded } from '@/frontend/components/shared/Loaded';
import AiField from '@/frontend/components/Agents/AiField';
import { aisOfAgent, changeAiOfAgent } from '@/frontend/components/AgentWithMemory/agentAis';
import { useReading, type Reading } from '@/frontend/hooks/useReading';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import { rolesService } from '@/frontend/services/roles';
import type { PersonaCreationDraftPayload, PublicRole } from '@/shared/types/enduringAgent';
import type { Model } from '@/shared/types/model';

/** Stands for the template "Helper", which is saved together with the first agent made from it. */
const HELPER = 'helper';

const suggestedApps = (template: PublicRole | undefined) => template?.suggestedApps.filter(({ status }) => status !== 'missing').map(({ mcpServerName }) => mcpServerName) ?? [];

export interface MakeMemoryAgentProps {
  payload: PersonaCreationDraftPayload;
  isSaved: boolean;
  templates: Reading<PublicRole[]>;
  /** Missing until they are known. */
  models: readonly Model[] | undefined;
  appName: (server: string) => string;
  onChange: (changes: Partial<PersonaCreationDraftPayload>) => void;
  onConnectAi: () => void;
  onTemplates: () => void;
  /** Waits until nothing of this is on its way to be saved as unfinished. */
  settle: () => Promise<unknown>;
  onMade: (id: string) => void;
}

/** Without a choice it is the AI of the template. */
function AiOfNewAgent({ template, models, chosen, onPick }: { template: string | undefined; models: readonly Model[]; chosen: Model | undefined; onPick: (model: Model) => void }) {
  const { t } = useI18n();
  const { value: ready } = useReading(template ? `ai of ${template}` : null, () => personasService.creationReadiness(template!), ['models']);
  return <AiField label={t('agentEdit.model')} models={models} value={chosen?.id ?? (template ? ready?.mainModelId : models[0].id)} onPick={onPick} />;
}

/** A name, what it is there for and a template are enough. Everything else is changed later, in its Setup. */
export default function MakeMemoryAgent({ payload, isSaved, templates, models, appName, onChange, onConnectAi, onTemplates, settle, onMade }: MakeMemoryAgentProps) {
  const { t, formatList } = useI18n();
  const doing = useDoing();
  const { name, mission } = payload;
  const helper = useRef<PublicRole>(undefined);
  const hasAi = models && models.length > 0;
  const [ai, setAi] = useState<Model>();

  const savedHelper = async () => helper.current ??= await rolesService.create({ name: t('agents.memory.helper'), prompt: t('agents.memory.helper.prompt') });
  const make = (choices: readonly PublicRole[]) => doing.run(async () => {
    const roleVersionId = payload.roleVersionId || (choices[0] ?? await savedHelper()).currentVersionId;
    const template = choices.find(({ currentVersionId }) => currentVersionId === roleVersionId);
    const memories = payload.memories.map(content => content.trim()).filter(Boolean);
    await settle();
    const { persona } = await personasService.create({
      name: name.trim(),
      roleVersionId,
      appRefs: payload.appsEdited ? payload.appRefs : suggestedApps(template),
      behaviorFlowRefs: payload.behaviorFlowRefs,
      idempotencyKey: payload.idempotencyKey,
      ...(payload.coreFlowRef ? { coreFlowRef: payload.coreFlowRef } : {}),
      ...(mission.trim() ? { mission: mission.trim() } : {}),
      ...(payload.avatarUrl.trim() ? { presentation: { avatarUrl: payload.avatarUrl.trim() } } : {}),
      ...(memories.length ? { initialMemories: memories.map(content => ({ content })) } : {}),
    });
    if (ai && models) {
      const [main] = aisOfAgent(await personasService.getComposition(persona.id), models).keys();
      if (main !== undefined && main !== ai.id) await changeAiOfAgent(persona.id, main, ai, models);
    }
    return persona.id;
  }, onMade);

  return (
    <Loaded from={templates} failed={t('agents.templates.notRead')}>
      {choices => {
        const chosen = payload.roleVersionId || choices[0]?.currentVersionId || HELPER;
        const template = choices.find(({ currentVersionId }) => currentVersionId === chosen);
        const apps = payload.appsEdited ? payload.appRefs : suggestedApps(template);
        return (
          <Stack component="form" spacing={2.5} onSubmit={event => { event.preventDefault(); void make(choices); }}>
            <Field autoFocus label={t('agents.memory.name')} value={name} onChange={event => onChange({ name: event.target.value })} />
            <Field multiline minRows={3} label={t('agents.memory.what')} help={t('agents.memory.what.help')} value={mission} onChange={event => onChange({ mission: event.target.value })} />
            <Stack spacing={0.5} sx={{ alignItems: 'flex-start' }}>
              <div style={{ width: '100%' }}>
                <Field select label={t('agents.memory.template')} help={t('agents.memory.template.help')} value={chosen} onChange={event => onChange({ roleVersionId: event.target.value })}>
                  {choices.map(({ id, name: label, currentVersionId }) => <MenuItem key={id} value={currentVersionId}>{label}</MenuItem>)}
                  {choices.length === 0 && <MenuItem value={HELPER}>{t('agents.memory.helper')}</MenuItem>}
                  {payload.roleVersionId && !template && <MenuItem value={chosen}>{t('agents.memory.template.before')}</MenuItem>}
                </Field>
              </div>
              <QuietButton size="small" onClick={onTemplates}>{t('agents.templates')}</QuietButton>
            </Stack>
            {hasAi && <AiOfNewAgent template={chosen === HELPER ? undefined : chosen} models={models} chosen={ai} onPick={setAi} />}
            {apps.length > 0 && <Typography variant="body2" color="textSecondary">{t('agents.memory.apps', { apps: formatList(apps.map(appName)) })}</Typography>}
            {hasAi === false && (
              <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
                <Typography>{t('agents.memory.noAi')}</Typography>
                <MainButton onClick={onConnectAi}>{t('agentEdit.model.connect')}</MainButton>
              </Stack>
            )}
            <Failed reason={doing.failed}>{t('agents.new.notMade')}</Failed>
            {hasAi !== false && (
              <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
                <MainButton type="submit" loading={doing.isBusy} disabled={!name.trim()}>{t('agents.memory.make')}</MainButton>
                <Typography variant="body2" color="textSecondary">{t('agents.memory.later')}</Typography>
              </Stack>
            )}
            <Typography role="status" variant="body2" color="textSecondary">{!isSaved && t('agentEdit.saving.not-saved')}</Typography>
          </Stack>
        );
      }}
    </Loaded>
  );
}
