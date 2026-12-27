import { useDeferredValue, useId, useMemo, useState } from 'react';
import Link from 'next/link';
import { morePlaces, places } from '@/frontend/components/ui/places';
import { CutText, Found, LongList, QuietButton } from '@/frontend/components/ui';
import { useMyRights } from '@/frontend/access/rights';
import { useAgents, useAgentsWithMemory, useAis, useApps } from '@/frontend/components/Agents/useAgentsData';
import { nameOfModel } from '@/frontend/components/models/page/modelOrder';
import { searchablePlaces } from '@/frontend/components/Settings/searchablePlaces';
import { findPlaces, matcherOf } from '@/frontend/components/Settings/searching';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import type { TranslationKey } from '@/frontend/i18n';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { whereUsedHref } from '@/utils/shared/whereUsed';
import styles from './ChatList.module.css';

interface Thing {
  name: string;
  /** The page it is on. */
  on: TranslationKey;
  href: string;
}

const readAutomations = () => plannedExecutionsService.list({ throwOnError: true });

/** Everything in FLUJO that has a name, besides the chats. */
function useNamedThings(): Thing[] {
  const { t } = useI18n();
  const rights = useMyRights();
  const { agents = [] } = useAgents();
  const { found: withMemory } = useAgentsWithMemory();
  const { models = [] } = useAis();
  const { apps = [] } = useApps();
  const { value: automations } = useReading('/api/planned-executions', readAutomations, ['automations']);
  const mayListPeople = rights?.includes('installation') ?? false;
  const { value: people } = useReading<{ users: { id: string; displayName: string }[] }>(mayListPeople ? '/api/accounts/users' : null, undefined, ['people']);
  return useMemo(() => [
    ...[...places, ...morePlaces].filter(({ needs }) => !needs || !rights || rights.includes(needs))
      .map(({ name, path }): Thing => ({ name: t(name), on: name, href: path })),
    ...agents.map(({ id, name }): Thing => ({ name, on: 'frame.agents', href: whereUsedHref({ kind: 'flow', id, name }) })),
    ...(withMemory?.agents ?? []).map(({ id, name }): Thing => ({ name, on: 'frame.agents', href: whereUsedHref({ kind: 'persona', id, name }) })),
    ...(automations?.executions ?? []).map(({ execution: { id, name } }): Thing => ({ name, on: 'frame.automations', href: whereUsedHref({ kind: 'automation', id, name }) })),
    ...apps.map(({ name, shownName }): Thing => ({ name: shownName ?? name, on: 'frame.apps', href: `/mcp?server=${encodeURIComponent(name)}` })),
    ...models.map((model): Thing => ({ name: nameOfModel(model), on: 'frame.models', href: whereUsedHref({ kind: 'policy', id: model.id, name: model.name }) })),
    ...(people?.users ?? []).map(({ displayName }): Thing => ({ name: displayName, on: 'settings.group.people', href: `/settings?section=users&person=${encodeURIComponent(displayName)}` })),
  ], [t, rights, agents, withMemory, automations, apps, models, people]);
}

/**
 * What the search beside "New chat" finds that is no chat. Most look for a chat, so above the chats it is only the
 * number, which opens it there. It is open by itself where no chat fits.
 */
export default function AlsoInFlujo({ text, isOnly, onOpen }: { text: string; isOnly: boolean; onOpen: () => void }) {
  const { t, locale, formatNumber } = useI18n();
  const query = useDeferredValue(text.trim(), '');
  const things = useNamedThings();
  const list = useId();
  const [isWanted, setIsWanted] = useState<boolean>();
  const searchable = useMemo(() => searchablePlaces(t, locale), [t, locale]);
  const found = useMemo(() => {
    if (!query) return [];
    const matches = matcherOf(query);
    const named = things.filter(({ name }) => matches(name));
    const { items, isNearest } = findPlaces(query, searchable);
    const settings = isNearest ? [] : items.map((item): Thing => ({
      name: t(item.title),
      on: 'href' in item ? item.title : 'frame.settings',
      href: 'href' in item ? item.href : `/settings?section=${item.id}`,
    }));
    return [...named, ...settings.filter(({ href }) => !named.some(thing => thing.href === href))];
  }, [things, query, t, searchable]);
  const isOpen = isWanted ?? isOnly;
  if (!query) return null;

  return (
    <>
      <Found search={query} count={found.length} where={t('chat.list.alsoInFlujo')} />
      {found.length > 0 && (
        <>
          <QuietButton size="small" aria-expanded={isOpen} aria-controls={isOpen ? list : undefined} onClick={() => setIsWanted(!isOpen)}>
            {t('chat.list.elsewhere', { count: formatNumber(found.length) })}
          </QuietButton>
          {isOpen && (
            <div id={list} className={styles.things}>
              <LongList main items={found} itemKey={({ name, href }) => `${href} ${name}`} label={t('chat.list.alsoInFlujo')}>
                {({ name, on, href }) => (
                  <Link href={href} onClick={onOpen} data-found>
                    <CutText variant="inherit">{name}</CutText>
                    {t(on) !== name && <span>{t(on)}</span>}
                  </Link>
                )}
              </LongList>
            </div>
          )}
        </>
      )}
    </>
  );
}
