'use client';

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { InputAdornment, TextField, Typography } from '@mui/material';
import CheckRounded from '@mui/icons-material/CheckRounded';
import SearchRounded from '@mui/icons-material/SearchRounded';
import { connectionLine, connectionOf } from '@/frontend/components/models/page/modelFacts';
import { CutText, ItemRow, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isTouchDevice } from '@/frontend/utils/keyboard';
import type { Model } from '@/shared/types/model';
import { distinctModelNames, distinctNames } from '@/utils/shared/distinctNames';
import { answererOfAi, isFirstThisThenThat, type Answerer } from './answerers';
import { NeedsAgent, useNeedsAgent } from './NeedsAgent';
import { useSetupServices, type AgentChoice } from './services';
import { Loaded, useLoaded } from './useLoaded';
import { useWhenAisChange } from './useWhenAisChange';
import styles from './Setup.module.css';

interface Row {
  answerer: Answerer;
  /** Tells those apart that have the same name. */
  name: string;
  about?: string;
}

const CHOICES = 'choices';

function Group({ title, rows, chosen, onChoose, more }: {
  title: string;
  rows: readonly Row[];
  chosen: Answerer;
  onChoose: (answerer: Answerer) => void;
  more?: ReactNode;
}) {
  if (!rows.length && !more) return null;
  return (
    <section aria-label={title} className={styles.group}>
      <Typography component="h3" variant="body2" color="textSecondary" className={styles.groupTitle}>{title}</Typography>
      <div data-part={CHOICES}>
        {rows.map(({ answerer, name, about }) => {
          const isChosen = answerer.id === chosen.id;
          return (
            <div key={answerer.id} data-answerer={answerer.id}>
              <ItemRow
                primary={name}
                secondary={about && <CutText variant="inherit">{about}</CutText>}
                selected={isChosen}
                trailing={isChosen ? <CheckRounded color="primary" fontSize="small" /> : undefined}
                onSelect={() => onChoose(answerer)}
              />
            </div>
          );
        })}
      </div>
      {more}
    </section>
  );
}

export function AnswererChooser({ chosen, onChoose, onConnect, onInOrder }: {
  chosen: Answerer;
  onChoose: (answerer: Answerer) => void;
  onConnect: () => void;
  onInOrder: () => void;
}) {
  const { t } = useI18n();
  const services = useSetupServices();
  const needsAgent = useNeedsAgent();
  const ais = useLoaded(services.ais, needsAgent ? null : 'ais');
  useWhenAisChange(ais.readAgain);
  const agents = useLoaded(services.agents, 'agents');
  const agentsWithMemory = useLoaded(services.agentsWithMemory, 'agents with memory');
  const [search, setSearch] = useState('');
  const searchField = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!isTouchDevice()) searchField.current?.focus(); }, []);

  const wanted = search.trim().toLocaleLowerCase();
  const found = (rows: Row[]) => wanted
    ? rows.filter(({ name, about }) => `${name} ${about ?? ''}`.toLocaleLowerCase().includes(wanted))
    : rows;
  const nameById = useMemo(() => distinctModelNames(ais.value ?? []), [ais.value]);
  const rowOfAi = (model: Model): Row => ({
    answerer: answererOfAi(model), name: nameById.get(model.id)!, about: connectionLine(connectionOf(model), { t }),
  });
  const rowOfOrder = (model: Model): Row => ({
    answerer: answererOfAi(model),
    name: nameById.get(model.id)!,
    about: (model.fallbackPolicy?.modelIds ?? []).map(id => nameById.get(id) ?? id).join(' → '),
  });
  const rows = (kind: Answerer['kind'], choices: readonly AgentChoice[]) => {
    const names = distinctNames(choices, ({ name }) => name, [({ folder }) => folder]);
    return found(choices.map(({ id, name, description }) => (
      { answerer: { kind, id, name }, name: names.get(id)!, about: description }
    )));
  };
  const takeFirst = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Enter' || !wanted) return;
    event.preventDefault();
    event.currentTarget.parentElement?.querySelector<HTMLElement>(`[data-part=${CHOICES}] button`)?.click();
  };
  const shared = { chosen, onChoose };

  return (
    <div className={styles.chooser}>
      <TextField
        fullWidth
        size="small"
        type="search"
        inputRef={searchField}
        value={search}
        onChange={event => setSearch(event.target.value)}
        onKeyDown={takeFirst}
        placeholder={t('common.search')}
        slotProps={{
          htmlInput: { 'aria-label': t('chat.setup.searchAnswerer') },
          input: { startAdornment: <InputAdornment position="start"><SearchRounded fontSize="small" /></InputAdornment> },
        }}
      />
      {needsAgent ? <NeedsAgent /> : (
        <Loaded from={ais} failed={t('chat.setup.aisNotLoaded')}>
          {models => (
            <Group
              title={t('chat.setup.ais')}
              rows={found(models.filter(model => !isFirstThisThenThat(model)).map(rowOfAi))}
              more={<QuietButton onClick={onConnect}>{t('chat.setup.connectAnother')}</QuietButton>}
              {...shared}
            />
          )}
        </Loaded>
      )}
      <Loaded from={agents} failed={t('chat.setup.agentsNotLoaded')}>
        {choices => <Group title={t('chat.setup.agents')} rows={rows('agent', choices)} {...shared} />}
      </Loaded>
      <Loaded from={agentsWithMemory} failed={t('chat.setup.memoryNotLoaded')}>
        {choices => <Group title={t('chat.setup.agentsWithMemory')} rows={rows('memory', choices)} {...shared} />}
      </Loaded>
      {ais.value && ais.value.filter(model => !isFirstThisThenThat(model)).length > 1 && (
        <Group
          title={t('chat.setup.inOrder')}
          rows={found(ais.value.filter(isFirstThisThenThat).map(rowOfOrder))}
          more={<QuietButton onClick={onInOrder}>{t('chat.setup.newOrder')}</QuietButton>}
          {...shared}
        />
      )}
    </div>
  );
}
