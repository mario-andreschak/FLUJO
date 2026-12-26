'use client';

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import partition from 'lodash/partition';
import { InputAdornment, TextField, Typography } from '@mui/material';
import CheckBoxOutlineBlankRounded from '@mui/icons-material/CheckBoxOutlineBlankRounded';
import CheckBoxRounded from '@mui/icons-material/CheckBoxRounded';
import CheckRounded from '@mui/icons-material/CheckRounded';
import SearchRounded from '@mui/icons-material/SearchRounded';
import { useAwayText } from '@/frontend/components/Fleet/useAwayText';
import { connectionLine } from '@/frontend/components/models/page/modelFacts';
import { connectionOf } from '@/shared/types/model/connection';
import Spinner from '@/frontend/components/shared/Spinner';
import { CutText, Found, ItemRow, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isTouchDevice } from '@/frontend/utils/keyboard';
import { fleetMachineOf, fleetModelName } from '@/shared/fleetModels';
import type { Model } from '@/shared/types/model';
import { distinctModelNames, distinctNames } from '@/utils/shared/distinctNames';
import { answererOfAi, isFirstThisThenThat, type Answerer } from './answerers';
import { NeedsAgent, useNeedsAgent } from './NeedsAgent';
import { NotTaken } from './NotTaken';
import { useSetupServices, type AgentChoice, type SharedChoice } from './services';
import { useFromMachine } from './useFromMachine';
import { isForbidden, Loaded } from '@/frontend/components/shared/Loaded';
import { useReading } from '@/frontend/hooks/useReading';
import { useWhenAisChange } from './useWhenAisChange';
import styles from './Setup.module.css';

interface Row {
  answerer: Answerer;
  /** Tells those apart that have the same name. */
  name: string;
  about?: string;
}

const CHOICES = 'choices';

interface Choosing {
  /** The ids of those who are chosen. */
  chosen: ReadonlySet<string>;
  /** Any number can be chosen, and choosing one again lets it go. */
  several?: boolean;
  onChoose: (answerer: Answerer) => void;
}

function Mark({ several, isChosen, isBusy }: { several: boolean; isChosen: boolean; isBusy: boolean }) {
  if (isBusy) return <Spinner size="small" />;
  if (!several) return isChosen && <CheckRounded color="primary" fontSize="small" />;
  return isChosen ? <CheckBoxRounded color="primary" fontSize="small" /> : <CheckBoxOutlineBlankRounded color="disabled" fontSize="small" />;
}

function Group({ title, rows, chosen, several = false, busy = null, onChoose, more }: Choosing & {
  /** The one that is being made usable. */
  busy?: string | null;
  title: string;
  rows: readonly Row[];
  more?: ReactNode;
}) {
  if (!rows.length && !more) return null;
  return (
    <section aria-label={title} className={styles.group}>
      <Typography component="h3" variant="body2" color="textSecondary" className={styles.groupTitle}>{title}</Typography>
      <div data-part={CHOICES}>
        {rows.map(({ answerer, name, about }) => {
          const isChosen = chosen.has(answerer.id);
          return (
            <div key={answerer.id} data-answerer={answerer.id}>
              <ItemRow
                primary={name}
                secondary={about && <CutText variant="inherit">{about}</CutText>}
                selected={isChosen}
                checked={several ? isChosen : undefined}
                trailing={<Mark several={several} isChosen={isChosen} isBusy={busy === answerer.id} />}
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

export function AnswererChooser({ meeting, onConnect, onInOrder, ...choosing }: Choosing & {
  /** Stands above everybody as long as nobody is searched. */
  meeting?: ReactNode;
  onConnect: () => void;
  onInOrder: () => void;
}) {
  const { t } = useI18n();
  const services = useSetupServices();
  const needsAgent = useNeedsAgent();
  const ais = useReading(needsAgent ? null : 'ais', services.ais);
  useWhenAisChange(ais.readAgain);
  const agents = useReading('agents', services.agents);
  const agentsWithMemory = useReading('agents with memory', services.agentsWithMemory);
  const [search, setSearch] = useState('');
  const searchField = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!isTouchDevice()) searchField.current?.focus(); }, []);

  const wanted = search.trim().toLocaleLowerCase();
  const found = (rows: Row[]) => wanted
    ? rows.filter(({ name, about }) => `${name} ${about ?? ''}`.toLocaleLowerCase().includes(wanted))
    : rows;
  const nameById = useMemo(() => distinctModelNames(ais.value ?? []), [ais.value]);
  const shared = useReading(needsAgent ? null : 'shared by machines', services.sharedByMachines);
  const fromMachine = useFromMachine((answerer) => { void shared.readAgain(); choosing.onChoose(answerer); });
  const choiceOf = (offer: SharedChoice) => {
    const input = { fleet: { machineId: offer.machineId, target: offer.callAs, targetKind: offer.kind } };
    return { key: `${offer.machineId}:${offer.callAs}`, name: fleetModelName(offer.name, offer.machineName), input };
  };
  const sharedChoices = wanted ? (shared.value ?? []).map(offer => ({ offer, ...choiceOf(offer) })) : [];
  const awayText = useAwayText((ais.value ?? []).map(fleetMachineOf));
  const rowOfAi = (model: Model): Row => ({
    answerer: answererOfAi(model),
    name: nameById.get(model.id)!,
    about: [awayText(fleetMachineOf(model)), connectionLine(connectionOf(model), { t })].filter(Boolean).join(' · '),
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
  const [inOrder, single] = partition(ais.value, isFirstThisThenThat);
  const fits = {
    ais: found(single.map(rowOfAi)),
    agents: rows('agent', agents.value ?? []),
    memory: rows('memory', agentsWithMemory.value ?? []),
    inOrder: found(inOrder.map(rowOfOrder)),
    shared: found(sharedChoices.map(({ key, name, offer }) => ({
      answerer: { kind: 'ai', id: key, name },
      name,
      about: [connectionLine({ kind: 'machine', name: offer.machineName, payment: offer.payment }, { t }), t('chat.setup.notUsedYet')].join(' · '),
    }))),
  };
  const areAllKnown = (needsAgent || (ais.value && (shared.value || shared.failure !== undefined))) && agents.value && agentsWithMemory.value;
  const count = Object.values(fits).reduce((all, { length }) => all + length, 0);
  const offersMore = !wanted || !count;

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
      <Found search={wanted} count={areAllKnown ? count : undefined} />
      {!wanted && meeting}
      {areAllKnown && !count && wanted && (
        <Typography variant="body2" color="textSecondary">{t('chat.find.nothing')}</Typography>
      )}
      {needsAgent ? <NeedsAgent /> : (
        <Loaded from={ais} failed={t('chat.setup.aisNotLoaded')}>
          {() => (
            <Group
              title={t('chat.setup.ais')}
              rows={fits.ais}
              more={offersMore && <QuietButton onClick={onConnect}>{t(single.length ? 'chat.setup.connectAnother' : 'chat.connect.title')}</QuietButton>}
              {...choosing}
            />
          )}
        </Loaded>
      )}
      {wanted && <NotTaken problem={fromMachine.problem} failed={fromMachine.failed} />}
      {wanted && !needsAgent && !isForbidden(shared) && (
        <Loaded from={shared} failed={t('chat.setup.sharedNotLoaded')}>
          {() => (
            <Group
              title={t('chat.a2a.fleetSection')}
              rows={fits.shared}
              chosen={choosing.chosen}
              busy={fromMachine.takenKey}
              onChoose={({ id }) => fromMachine.take(sharedChoices.find(({ key }) => key === id)!)}
            />
          )}
        </Loaded>
      )}
      <Loaded from={agents} failed={t('chat.setup.agentsNotLoaded')}>
        {() => <Group title={t('chat.setup.agents')} rows={fits.agents} {...choosing} />}
      </Loaded>
      <Loaded from={agentsWithMemory} failed={t('chat.setup.memoryNotLoaded')}>
        {() => <Group title={t('chat.setup.agentsWithMemory')} rows={fits.memory} {...choosing} />}
      </Loaded>
      {single.length > 1 && (
        <Group
          title={t('chat.setup.inOrder')}
          rows={fits.inOrder}
          more={offersMore && <QuietButton onClick={onInOrder}>{t('chat.setup.newOrder')}</QuietButton>}
          {...choosing}
        />
      )}
    </div>
  );
}
