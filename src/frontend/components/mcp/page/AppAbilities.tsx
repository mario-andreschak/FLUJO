'use client';

import { useState } from 'react';
import { Box, Stack, Typography, useMediaQuery, type Theme } from '@mui/material';
import { Fold, QuietButton, Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import { viewInWords } from '@/frontend/utils/shippedApps';
import type { AppStatus } from '@/shared/types/mcp/appStatus';
import { mcpAppsEnabled, mcpSkillsEnabled } from '@/shared/utils/mcpClientFeatures';
import AbilityList, { BesideTheList, roomFor } from './AbilityList';
import AppFile from './AppFile';
import { isInTrouble, type AppConfig, type AppState } from './appFacts';
import AppPrompt from './AppPrompt';
import AppSkill from './AppSkill';
import AppView from './AppView';
import ToolTry from './ToolTry';
import { useAbilities } from './useAbilities';
import type { ToolToTry } from './useAppAddress';
import { useAppSkills } from './useAppSkills';

/** What an app can do keeps its place while the app starts again, so nothing moves away under the cursor. */
function useIsThere(isKnown: boolean, state: AppState | undefined): boolean {
  const [was, setWas] = useState(false);
  const is = isKnown || (state?.kind === 'starting' ? was : !isInTrouble(state));
  if (is !== was) setWas(is);
  return is;
}

/** Tools with "Try", views, files, prompts and skills. An app that sleeps is only woken when the person wants to see it. */
export default function AppAbilities({ app, state, status, tool, isWhole = false, onTool }: {
  app: AppConfig;
  state?: AppState;
  status?: AppStatus;
  /** The tool that is open to try, as the address names it. */
  tool?: ToolToTry;
  /** It has a page of its own: always open, and what is tried stands beside the list. */
  isWhole?: boolean;
  onTool: (name: string | undefined) => void;
}) {
  const { t } = useI18n();
  const hasTool = tool !== undefined;
  const [isUnfolded, setIsUnfolded] = useState(hasTool || isWhole);
  useResetOnChange(hasTool, isOpened => { if (isOpened) setIsUnfolded(true); });
  const [open, setOpen] = useState<string>();
  const isNarrow = useMediaQuery<Theme>(theme => theme.breakpoints.down('md'));
  const [beside, setBeside] = useState<HTMLElement | null>(null);
  const isAsked = isUnfolded && (state?.kind === 'works' || state?.kind === 'sleeps');
  const version = `${status?.toolCount} ${status?.resourceListVersion}`;
  const { value: known, readAgain } = useAbilities(isAsked ? app : null, version);
  const skills = useAppSkills(isAsked && mcpSkillsEnabled(app) ? app : null, version);

  const isThere = useIsThere(known !== undefined, state);
  if (!isThere) return null;
  const isOff = state?.kind === 'off';
  const value = isOff ? undefined : known;
  const list = (kind: string) => ({ openId: open?.startsWith(`${kind} `) ? open : undefined, onOpen: setOpen });
  const isNothing = value && !value.failed && !skills.skills.length
    && !value.tools.length && !value.views.length && !value.files.length && !value.patterns.length && !value.prompts.length;

  const content = (
    <Stack spacing={2}>
      {isOff && <Typography color="textSecondary">{t('apps.abilities.off')}</Typography>}
      {(isAsked || state?.kind === 'starting') && !value && <Typography role="status" color="textSecondary" sx={{ minHeight: roomFor(status?.toolCount ?? 0) }}>{t('common.loading')}</Typography>}
      {value?.failed && status?.people?.use !== 'nothing' && (
        <div role="alert">
          <Typography component="div" color="textSecondary"><Reason says={t('apps.abilities.failed')}>{value.failed}</Reason></Typography>
          <QuietButton sx={{ ml: -1.5 }} onClick={readAgain}>{t('common.tryAgain')}</QuietButton>
        </div>
      )}
      {isNothing && <Typography color="textSecondary">{t('apps.abilities.none')}</Typography>}
      {value && (
        <>
          <AbilityList
            title={t('apps.tools')}
            action={t('apps.tool.try')}
            openId={tool?.name}
            onOpen={onTool}
            items={value.tools.map(item => ({
              id: item.name,
              name: item.title ?? item.annotations?.title ?? item.name,
              about: item.description,
              body: () => (
                <ToolTry
                  key={JSON.stringify(tool?.arguments)}
                  serverName={app.name}
                  tool={item}
                  prefilled={tool?.name === item.name ? tool.arguments : undefined}
                />
              ),
            }))}
          />
          {mcpAppsEnabled(app) && (
            <AbilityList
              title={t('apps.views')}
              action={t('apps.look')}
              {...list('view')}
              items={value.views.map(view => viewInWords(view, t)).map(({ uri, name: title, description }) => ({
                id: `view ${uri}`, name: title, about: description, body: () => <AppView serverName={app.name} name={title} uri={uri} />,
              }))}
            />
          )}
          <AbilityList
            title={t('apps.files')}
            action={t('apps.look')}
            {...list('file')}
            items={[
              ...value.files.map(({ uri, name: title, description }) => ({
                id: `file ${uri}`, name: title || uri, about: description || uri, body: () => <AppFile serverName={app.name} uri={uri} />,
              })),
              ...value.patterns.map(({ uriTemplate, name: title }) => ({ id: `file ${uriTemplate}`, name: title || uriTemplate, about: uriTemplate })),
            ]}
          />
          <AbilityList
            title={t('apps.prompts')}
            action={t('apps.look')}
            {...list('prompt')}
            items={value.prompts.map(prompt => ({
              id: `prompt ${prompt.name}`,
              name: prompt.title ?? prompt.name,
              about: prompt.description,
              body: () => <AppPrompt serverName={app.name} prompt={prompt} />,
            }))}
          />
        </>
      )}
      <AbilityList
        title={t('apps.skills')}
        action={t('apps.look')}
        {...list('skill')}
        items={skills.skills.map(entry => ({
          id: `skill ${entry.uri}`,
          name: entry.frontmatter.name,
          about: entry.frontmatter.description,
          body: () => (
            <AppSkill
              hasChat={skills.hasChat}
              isInChat={skills.isInChat(entry)}
              cannotCheck={skills.cannotCheck(entry)}
              onLoad={() => skills.load(entry)}
            />
          ),
        }))}
      />
      {skills.failed && <Typography component="div" role="alert" color="textSecondary"><Reason says={t('apps.skills.failed')}>{skills.failed}</Reason></Typography>}
    </Stack>
  );
  if (isWhole) {
    return (
      <BesideTheList value={isNarrow ? null : beside}>
        <Box sx={{ display: 'grid', gap: 3, gridTemplateColumns: isNarrow ? 'minmax(0, 1fr)' : 'minmax(0, 2fr) minmax(0, 3fr)', alignItems: 'start' }}>
          {content}
          {!isNarrow && (
            <Box sx={{ position: 'sticky', top: 0, minWidth: 0 }}>
              <Box ref={setBeside} sx={{ '&:not(:empty) + *': { display: 'none' } }} />
              {value && !isNothing && <Typography color="textSecondary">{t('apps.abilities.choose')}</Typography>}
            </Box>
          )}
        </Box>
      </BesideTheList>
    );
  }
  return <Fold title={t('apps.abilities')} open={isUnfolded} onToggle={open => { setIsUnfolded(open); if (!open && hasTool) onTool(undefined); }}>{content}</Fold>;
}
