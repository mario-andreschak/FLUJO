"use client";

import React, { useEffect, useState } from 'react';
import { Alert, CircularProgress, Typography } from '@mui/material';
import { ItemRow, LongList, MoreMenu, QuietButton, Section, StatusLabel, type MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Flow } from '@/frontend/types/flow/flow';
import { localizePersonaFlow } from '@/frontend/utils/personaFlowLabels';
import { personaFlowBuilderUrl, personaReturnPath } from '@/frontend/utils/personaFlowNavigation';
import { localizeRoleBehavior } from '@/frontend/utils/roleBehaviorLabels';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { PersonaBehaviorFlowCard, PersonaComposition, PersonaFlowCard } from '@/shared/types/enduringAgent';
import { useAgentPage } from '../AgentContext';
import { shownAbilities } from './abilities';
import AbilitySheet, { type Shown } from './AbilitySheet';
import AgentPicker from './AgentPicker';
import { useComposition, type Target } from './useComposition';

const MOST_ABILITIES = 64;

export default function HowItWorks({ opened, onShown }: { opened?: string; onShown: (shown: boolean) => void }) {
  const { t } = useI18n();
  const { id, detail, hrefTo } = useAgentPage();
  const { parts, failed, load, ...changes } = useComposition();
  const [picking, setPicking] = useState<Target | null>(null);
  const open = (part: string) => window.history.pushState(null, '', hrefTo({ tab: 'setup', section: part }));
  const loaded = parts !== null || failed;
  useEffect(() => onShown(loaded), [loaded, onShown]);

  if (!parts) {
    return (
      <Section title={t('agentPage.setup.howItWorks')} anchor="abilities">
        {failed ? (
          <Typography component="div" color="textSecondary">
            {t('agentPage.setup.partsFailed')}
            <QuietButton onClick={() => void load()}>{t('ui.tryAgain')}</QuietButton>
          </Typography>
        ) : <CircularProgress size={20} aria-label={t('agentPage.loading')} />}
      </Section>
    );
  }

  const { composition, flows } = parts;
  const { core } = composition;
  const abilities = shownAbilities(composition);
  const flowName = (card: PersonaFlowCard) => (card.flow
    ? localizePersonaFlow(card.flow as Flow, detail.persona, t).name
    : t('agentPage.setup.agentMissing'));
  const describe = (card: PersonaFlowCard) => t(
    card.binding.mode === 'persona_copy' ? 'agentPage.setup.runsOwnCopy' : 'agentPage.setup.runs',
    { agent: flowName(card) },
  );
  const secondary = (card: PersonaFlowCard, automatic = false) => (
    card.readiness.state === 'ready'
      ? [describe(card), automatic ? t('agentPage.setup.runsByItself') : ''].filter(Boolean).join(' · ')
      : (
        <StatusLabel
          state="needs-you"
          label={t(card.flow ? 'agentPage.setup.needsLook' : 'agentPage.setup.agentMissing')}
          detail={card.flow ? describe(card) : t('agentPage.setup.chooseAnother')}
        />
      )
  );
  const links = (card: PersonaFlowCard): MoreMenuItem[] => (card.flow ? [
    { key: 'open', label: t('agentPage.setup.openSteps'), href: personaFlowBuilderUrl(card.effectiveFlowRef, personaReturnPath(id)) },
    ...(card.readiness.state === 'ready'
      ? [{ key: 'try', label: t('agentPage.setup.tryOut'), href: withWorkspaceUrl(`/chat?flow=${encodeURIComponent(card.effectiveFlowRef)}`) }]
      : []),
  ] : []);
  const back = (card: PersonaFlowCard, target: Target): MoreMenuItem[] => {
    const shared = card.binding.mode === 'persona_copy' ? card.binding.sharedFlowRef : undefined;
    return shared && flows.some((flow) => flow.id === shared) ? [{ key: 'back', label: t('agentPage.setup.backToShared'), onSelect: () => void changes.use(target, shared, composition) }] : [];
  };
  const abilityName = (card: PersonaBehaviorFlowCard) => (
    localizeRoleBehavior({ key: card.slotKey, name: card.name, description: card.description }, t).name
  );

  const abilityRow = (card: PersonaBehaviorFlowCard) => {
    const name = abilityName(card);
    const place = abilities.findIndex(({ ref }) => ref === card.ref);
    const target: Target = { kind: 'ability', ref: card.ref, name };
    const swap = (key: string, label: string, other?: PersonaBehaviorFlowCard): MoreMenuItem[] => (
      other ? [{ key, label, onSelect: () => void changes.swap(card.ref, other.ref) }] : []
    );
    return (
      <ItemRow
        onSelect={() => open(card.ref)}
        primary={name}
        secondary={secondary(card, card.slotKey === 'maintain_memory')}
        trailing={(
          <MoreMenu
            label={t('agentPage.more', { name })}
            items={[
              { key: 'change', label: t('agentPage.setup.chooseAnother'), onSelect: () => setPicking(target) },
              ...links(card),
              ...swap('up', t('agentPage.moveUp'), abilities[place - 1]),
              ...swap('down', t('agentPage.moveDown'), abilities[place + 1]),
              ...back(card, target),
              { key: 'improve', label: t('agentPage.improve'), href: withWorkspaceUrl(`/harness?personaId=${encodeURIComponent(id)}&behaviorId=${encodeURIComponent(card.ref)}`) },
              { key: 'remove', label: t('agentPage.remove'), onSelect: () => void changes.remove(card.ref, name, composition) },
            ]}
          />
        )}
      />
    );
  };

  const shown = ((now: PersonaComposition): Shown | null => {
    if (opened === 'steps') return now.core ? { card: now.core, title: t('agentPage.setup.steps'), binding: detail.behaviorBindings.find(({ slotKey }) => slotKey === 'primary') } : null;
    const card = abilities.find(({ ref }) => ref === opened);
    return card ? { card, ability: card, title: abilityName(card), binding: detail.behaviorBindings.find(({ id: bindingId }) => bindingId === card.ref) } : null;
  })(composition);

  return (
    <>
      <Section title={t('agentPage.setup.howItWorks')}>
        {composition.appIssues?.map(({ name, problem }) => (
          <Alert key={name} severity="warning" sx={{ mb: 1 }}>
            {t(problem === 'missing' ? 'agentPage.setup.appMissing' : 'agentPage.setup.appOff', { name })}
          </Alert>
        ))}
        <ItemRow
          {...(core ? { onSelect: () => open('steps') } : {})}
          primary={t('agentPage.setup.steps')}
          secondary={core ? secondary(core) : t('agentPage.setup.agentMissing')}
          trailing={(
            <>
              <QuietButton size="small" onClick={() => setPicking({ kind: 'steps' })}>{t('agentPage.change')}</QuietButton>
              <MoreMenu
                label={t('agentPage.more', { name: t('agentPage.setup.steps') })}
                items={core ? [...links(core), ...back(core, { kind: 'steps' })] : []}
              />
            </>
          )}
        />
      </Section>
      <Section
        title={t('agentPage.abilities')}
        description={t('agentPage.setup.abilitiesHelp')}
        anchor="abilities"
        action={composition.behaviors.length < MOST_ABILITIES
          ? <QuietButton onClick={() => setPicking({ kind: 'new' })}>{t('agentPage.setup.addAbility')}</QuietButton>
          : <Typography variant="body2" color="textSecondary">{t('agentPage.setup.mostAbilities', { count: MOST_ABILITIES })}</Typography>}
      >
        {abilities.length > 0
          ? <LongList items={abilities} itemKey={({ ref }) => ref}>{abilityRow}</LongList>
          : <Typography color="textSecondary">{t('agentPage.can.noAbilities')}</Typography>}
      </Section>
      <AgentPicker
        target={picking}
        flows={flows}
        coreFlowRef={composition.coreFlowRef}
        onClose={() => setPicking(null)}
        onUse={(target, flow) => { setPicking(null); void changes.use(target, flow.id, composition); }}
        onCopy={(target, flow) => { setPicking(null); void changes.useOwnCopy(target, flow.id, composition); }}
      />
      <AbilitySheet shown={shown} changes={changes} onClose={() => window.history.replaceState(null, '', hrefTo({ tab: 'setup' }))} />
    </>
  );
}
