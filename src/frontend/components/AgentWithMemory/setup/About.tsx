"use client";

import React from 'react';
import { Avatar, Box, Stack } from '@mui/material';
import { QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import type { PersonaSettingsOptions, UpdatePersonaInput } from '@/shared/types/enduringAgent';
import { useAgentPage } from '../AgentContext';
import SavedChoice from '../SavedChoice';
import SavedField from '../SavedField';

const isLink = (value: string) => /^(https?:|data:image\/|\/)/i.test(value.trim());

export default function About({ options }: { options: PersonaSettingsOptions | null }) {
  const { t } = useI18n();
  const { id, detail, change, act } = useAgentPage();
  const { persona, roleVersion } = detail;
  const picture = persona.presentation?.avatarUrl ?? '';
  const language = persona.presentation?.language ?? '';
  const save = (input: UpdatePersonaInput) => change(() => personasService.update(id, input));

  const languages = options?.languages.map(({ code, label }) => ({ value: code, label })) ?? [];
  const templates = options?.roles.map(({ roleVersionId, name }) => ({ value: roleVersionId, label: name })) ?? [];
  const withStored = (choices: { value: string; label: string }[], stored: string, label: string) => (
    !stored || choices.some(({ value }) => value === stored) ? choices : [{ value: stored, label }, ...choices]
  );

  return (
    <Section title={t('agentPage.setup.about')}>
      <Stack spacing={2.5} sx={{ pt: 1 }}>
        <SavedField
          field="name"
          label={t('agentPage.setup.name')}
          stored={persona.name}
          problem={(value) => (value.trim() ? undefined : t('agentPage.setup.needsName'))}
          save={(name) => save({ name: name.trim() })}
          slotProps={{ htmlInput: { maxLength: 160 } }}
        />
        <SavedField
          field="mission"
          label={t('agentPage.setup.mission')}
          help={t('agentPage.setup.missionHelp')}
          multiline
          minRows={3}
          stored={persona.mission ?? ''}
          save={(mission) => save({ mission: mission.trim() || null })}
          slotProps={{ htmlInput: { maxLength: 20_000 } }}
        />
        <Box sx={{ display: 'flex', alignItems: 'flex-end', gap: 1.5, flexWrap: 'wrap' }}>
          <Box sx={{ flex: '1 1 260px', minWidth: 0 }}>
            <SavedField
              field="picture"
              label={t('agentPage.setup.picture')}
              help={t('agentPage.setup.pictureHelp')}
              type="url"
              stored={picture}
              problem={(value) => (!value.trim() || isLink(value) ? undefined : t('agentPage.setup.pictureInvalid'))}
              save={(value) => save({ presentation: { avatarUrl: value.trim() || null } })}
              slotProps={{ htmlInput: { maxLength: 2_000 } }}
            />
          </Box>
          {picture ? (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Avatar src={picture} alt={t('agentPage.setup.picturePreview')} />
              <QuietButton
                onClick={() => void act(() => personasService.update(id, { presentation: { avatarUrl: null } }), {
                  message: t('agentPage.setup.pictureRemoved'),
                  run: () => personasService.update(id, { presentation: { avatarUrl: picture } }),
                })}
              >
                {t('agentPage.setup.removePicture')}
              </QuietButton>
            </Box>
          ) : null}
        </Box>
        <Box>
          <SavedChoice
            field="language"
            label={t('agentPage.setup.language')}
            description={t('agentPage.setup.languageHelp')}
            stored={language}
            options={[{ value: '', label: t('agentPage.setup.languageDefault') }, ...withStored(languages, language, language)]}
            save={(value) => save({ presentation: { language: value || null } })}
          />
          <SavedChoice
            field="template"
            label={t('agentPage.setup.template')}
            description={t('agentPage.setup.templateHelp')}
            stored={persona.roleVersionId}
            options={withStored(templates, persona.roleVersionId, t('agentPage.setup.templateSaved', { name: roleVersion.name }))}
            save={(roleVersionId) => change(async () => {
              const { persona: { updatedAt } } = await personasService.get(id);
              return personasService.update(id, { roleVersionId, expectedUpdatedAt: updatedAt });
            })}
          />
        </Box>
      </Stack>
    </Section>
  );
}
