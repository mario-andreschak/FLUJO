'use client';

import { useState, type ReactNode } from 'react';
import { Chip, MenuItem, Stack, Typography, useMediaQuery } from '@mui/material';
import AutoAwesomeOutlined from '@mui/icons-material/AutoAwesomeOutlined';
import LinkRounded from '@mui/icons-material/LinkRounded';
import TuneRounded from '@mui/icons-material/TuneRounded';
import UploadFileRounded from '@mui/icons-material/UploadFileRounded';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { NotLoaded } from '@/frontend/components/shared/Loaded';
import { useReading } from '@/frontend/hooks/useReading';
import { BigChoices, ChoiceRow, Field, Found, QuietButton, Said } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useMoreOnScroll } from '@/frontend/hooks/useMoreOnScroll';
import { mcpService } from '@/frontend/services/mcp';
import { request } from '@/frontend/utils/request';
import { getMcpFormat } from '@/utils/mcp/mcpFormats';
import { readPastedSource, type PastedSource } from '@/utils/mcp/pastedSource';
import type { SpotlightCache } from '@/utils/mcp/registry';
import AddFailed from './AddFailed';
import { OFFER_FILTERS, OFFER_ORDERS, offersFor, type OfferFilter, type OfferOrder } from './offerFilter';
import { offerFromMarket, offerOf, type AppOffer, type NewApp } from './offers';
import OfferTiles from './OfferTile';
import { bestFor, inWords } from './recommended';
import { useMarket } from './useMarket';

async function readyMade(): Promise<AppOffer[]> {
  const { cache } = await request<{ cache: SpotlightCache }>('/api/mcp-registry/spotlight');
  return cache.entries.flatMap(({ result, env }) => result ? [offerFromMarket(result, env)] : []);
}

export type Pasted = Exclude<PastedSource, { kind: 'search' }>;

/** The apps a pasted config lists, or the one an address or a command stands for. */
export async function appsIn(pasted: Exclude<Pasted, { kind: 'github' }>): Promise<{ apps: NewApp[]; skipped?: string[]; isIncomplete: boolean }> {
  if (pasted.kind === 'config') {
    const { servers, skipped } = getMcpFormat('claude').import(pasted.text);
    if (servers.length) return { apps: servers, skipped, isIncomplete: false };
  }
  const { config, missingInputs, error } = await mcpService.resolveSource(pasted.kind === 'address' ? pasted.url : pasted.text);
  if (!config) throw new Error(error ?? '');
  const env = pasted.kind === 'command' ? pasted.env : undefined;
  return { apps: [env ? { ...config, env: { ...config.env, ...env } } : config], isIncomplete: Boolean(missingInputs?.some(name => !env?.[name])) };
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <Typography component="h3" variant="body2" color="textSecondary" sx={{ px: 1, mb: 0.5 }}>{title}</Typography>
      {children}
    </section>
  );
}

/** What the offers must have, and how they are sorted. */
function Narrowing({ wanted, order, onWanted, onOrder }: {
  wanted: readonly OfferFilter[];
  order: OfferOrder;
  onWanted: (wanted: OfferFilter[]) => void;
  onOrder: (order: OfferOrder) => void;
}) {
  const { t } = useI18n();
  return (
    <Stack direction="row" useFlexGap spacing={0.75} sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
      {OFFER_FILTERS.map(filter => {
        const isOn = wanted.includes(filter);
        return (
          <Chip
            key={filter}
            label={t(`apps.add.filter.${filter}`)}
            aria-pressed={isOn}
            color={isOn ? 'primary' : undefined}
            variant={isOn ? 'filled' : 'outlined'}
            onClick={() => onWanted(isOn ? wanted.filter(one => one !== filter) : [...wanted, filter])}
          />
        );
      })}
      <Field
        select
        isLabelHidden
        size="small"
        name="offerOrder"
        label={t('ui.list.sort')}
        value={order}
        onChange={event => onOrder(OFFER_ORDERS.find(one => one === event.target.value) ?? 'best')}
        sx={{ ml: 'auto', minWidth: 130 }}
      >
        {OFFER_ORDERS.map(one => <MenuItem key={one} value={one}>{t(`apps.add.order.${one}`)}</MenuItem>)}
      </Field>
    </Stack>
  );
}

const shortAddress = (url: string) => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');

/** One field that understands what is pasted into it and searches while the person types. */
export default function AddMenu({ text, onText, onOffer, onGithub, onApps, onAi, onMyself, onChooseFile }: {
  /** What was typed or pasted. */
  text: string;
  onText: (text: string) => void;
  onOffer: (offer: AppOffer) => void;
  onGithub: (repositoryUrl: string) => void;
  /** Adds what was pasted. */
  onApps: (apps: NewApp[], skipped?: string[]) => Promise<void>;
  onAi: (wish: string) => void;
  onMyself: () => void;
  onChooseFile: () => void;
}) {
  const { t } = useI18n();
  const isTouched = useMediaQuery('(hover: none) and (pointer: coarse)');
  const [wanted, setWanted] = useState<OfferFilter[]>([]);
  const [order, setOrder] = useState<OfferOrder>('best');
  const pasted = readPastedSource(text);
  const words = pasted.kind === 'search' ? pasted.text : '';
  const market = useMarket(words);
  const ready = useReading('ready', readyMade);
  const adding = useDoing();
  const moreRef = useMoreOnScroll(market.more ?? null);
  const readyMatches = offersFor(bestFor(words, ready.value?.map(offer => inWords(offer, t)) ?? []), wanted, order);
  const isReady = new Set(readyMatches.map(({ id }) => id));
  const offers = offersFor(market.results.map(result => inWords(offerFromMarket(result), t)).filter(({ id }) => !isReady.has(id)), wanted, order);

  const use = () => {
    if (pasted.kind === 'search' || adding.isBusy) return;
    if (pasted.kind === 'github') { onGithub(pasted.repositoryUrl); return; }
    void adding.run(async () => {
      const { apps, skipped, isIncomplete } = await appsIn(pasted);
      if (isIncomplete) onOffer(offerOf(apps[0]));
      else await onApps(apps, skipped);
    });
  };

  const offered = pasted.kind === 'search' ? undefined : t(adding.isBusy ? 'apps.add.adding' : `apps.add.pasted.${pasted.kind}`);
  const offeredAbout = pasted.kind === 'github' ? shortAddress(pasted.repositoryUrl) : pasted.kind === 'address' ? shortAddress(pasted.url)
    : pasted.kind === 'command' ? pasted.text : t('apps.add.pasted.about');

  return (
    <Stack spacing={2.5} data-tour="add-app">
      <form onSubmit={event => { event.preventDefault(); use(); }}>
        <Field
          autoFocus
          name="wanted"
          label={t('apps.add.field')}
          help={isTouched ? undefined : t('apps.add.fieldHelp')}
          multiline
          maxRows={8}
          value={text}
          onChange={event => onText(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); use(); } }}
        />
      </form>
      <Found search={words} count={market.isLoading ? undefined : readyMatches.length + offers.length} />
      <Said>{offered}</Said>
      {offered && (
        <div>
          <ChoiceRow icon={<LinkRounded fontSize="small" />} name={offered} about={offeredAbout} onChoose={use} />
          <AddFailed reason={adding.failed}>{t('apps.add.notUnderstood')}</AddFailed>
        </div>
      )}
      <BigChoices
        choices={[
          { key: 'ai', label: t('apps.add.ai'), about: t('apps.add.ai.about'), icon: <AutoAwesomeOutlined />, onChoose: () => onAi(words) },
          { key: 'file', label: t('apps.add.chooseFile'), about: t('apps.add.chooseFile.about'), icon: <UploadFileRounded />, onChoose: onChooseFile },
          { key: 'myself', label: t('apps.add.myself'), about: t('apps.add.myself.about'), icon: <TuneRounded />, onChoose: onMyself },
        ]}
      />
      {pasted.kind === 'search' && <Narrowing wanted={wanted} order={order} onWanted={setWanted} onOrder={setOrder} />}
      {pasted.kind === 'search' && (readyMatches.length > 0 || (!words && (!ready.value || wanted.length > 0))) && (
        <Section title={t('apps.add.ready')}>
          {!ready.value && (ready.failure
            ? <NotLoaded from={ready}>{t('apps.add.marketFailed')}</NotLoaded>
            : <Typography color="textSecondary" sx={{ px: 1 }}>{t('apps.add.searching')}</Typography>)}
          {ready.value && !readyMatches.length && <Typography color="textSecondary" sx={{ px: 1 }}>{t('ui.list.nothingFound')}</Typography>}
          <OfferTiles offers={readyMatches} onOffer={onOffer} />
        </Section>
      )}
      {words && (
        <Section title={t('apps.add.market')}>
          <OfferTiles offers={offers} onOffer={onOffer} />
          <Typography color="textSecondary" sx={{ px: 1 }}>
            {market.isLoading ? t('apps.add.searching') : !offers.length && !market.failed ? t('apps.add.nothing') : ''}
          </Typography>
          {market.failed && (
            <>
              <Failed reason={market.failed}>{t('apps.add.marketFailed')}</Failed>
              <QuietButton onClick={market.tryAgain}>{t('common.tryAgain')}</QuietButton>
            </>
          )}
          {(market.more || market.isLoadingMore) && (
            <QuietButton ref={moreRef} loading={market.isLoadingMore} onClick={() => market.more?.()}>{t('apps.add.more')}</QuietButton>
          )}
        </Section>
      )}
    </Stack>
  );
}
