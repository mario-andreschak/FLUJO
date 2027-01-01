'use client';

import { useState, type ReactNode } from 'react';
import { Stack, Typography, useMediaQuery } from '@mui/material';
import AutoAwesomeOutlined from '@mui/icons-material/AutoAwesomeOutlined';
import LinkRounded from '@mui/icons-material/LinkRounded';
import TuneRounded from '@mui/icons-material/TuneRounded';
import UploadFileRounded from '@mui/icons-material/UploadFileRounded';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { NotLoaded } from '@/frontend/components/shared/Loaded';
import { useReading } from '@/frontend/hooks/useReading';
import ServerLogo from '@/frontend/components/mcp/MCPServerManager/ServerLogo';
import { ChoiceRow, CutText, Field, Found, LongList, QuietButton, Said } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useMoreOnScroll } from '@/frontend/hooks/useMoreOnScroll';
import { mcpService } from '@/frontend/services/mcp';
import { request } from '@/frontend/utils/request';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { getMcpFormat } from '@/utils/mcp/mcpFormats';
import { readPastedSource, type PastedSource } from '@/utils/mcp/pastedSource';
import type { SpotlightCache } from '@/utils/mcp/registry';
import AddFailed from './AddFailed';
import { offerFromMarket, offerOf, type AppOffer, type NewApp } from './offers';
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
  return { apps: [config], isIncomplete: Boolean(missingInputs?.length) };
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <Typography component="h3" variant="body2" color="textSecondary" sx={{ px: 1, mb: 0.5 }}>{title}</Typography>
      {children}
    </section>
  );
}

function OfferRow({ offer, onOpen }: { offer: AppOffer; onOpen: () => void }) {
  return (
    <ChoiceRow
      onChoose={onOpen}
      icon={<ServerLogo name={offer.title} config={{ ...offer.choices[0]?.config, source: undefined } as MCPServerConfig} size={32} />}
      name={offer.title}
      about={offer.about && <CutText component="span" variant="body2" color="textSecondary" lines={2}>{offer.about}</CutText>}
    />
  );
}

const shortAddress = (url: string) => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');

/** One field that understands what is pasted into it and searches while the person types. */
export default function AddMenu({ onOffer, onGithub, onApps, onAi, onMyself, onChooseFile }: {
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
  const [text, setText] = useState('');
  const pasted = readPastedSource(text);
  const words = pasted.kind === 'search' ? pasted.text : '';
  const market = useMarket(words);
  const ready = useReading('ready', readyMade);
  const adding = useDoing();
  const moreRef = useMoreOnScroll(market.more ?? null);
  const readyMatches = bestFor(words, ready.value?.map(offer => inWords(offer, t)) ?? []);
  const isReady = new Set(readyMatches.map(({ id }) => id));
  const offers = market.results.map(result => inWords(offerFromMarket(result), t)).filter(({ id }) => !isReady.has(id));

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
          onChange={event => setText(event.target.value)}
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
      <Stack>
        <ChoiceRow icon={<AutoAwesomeOutlined fontSize="small" />} name={t('apps.add.ai')} about={t('apps.add.ai.about')} onChoose={() => onAi(words)} />
        <ChoiceRow icon={<UploadFileRounded fontSize="small" />} name={t('apps.add.chooseFile')} about={t('apps.add.chooseFile.about')} onChoose={onChooseFile} />
        <ChoiceRow icon={<TuneRounded fontSize="small" />} name={t('apps.add.myself')} about={t('apps.add.myself.about')} onChoose={onMyself} />
      </Stack>
      {pasted.kind === 'search' && (readyMatches.length > 0 || (!words && !ready.value)) && (
        <Section title={t('apps.add.ready')}>
          {!ready.value && (ready.failure
            ? <NotLoaded from={ready}>{t('apps.add.marketFailed')}</NotLoaded>
            : <Typography color="textSecondary" sx={{ px: 1 }}>{t('apps.add.searching')}</Typography>)}
          <LongList main items={readyMatches} itemKey={({ id }) => id}>{offer => <OfferRow offer={offer} onOpen={() => onOffer(offer)} />}</LongList>
        </Section>
      )}
      {words && (
        <Section title={t('apps.add.market')}>
          <LongList main items={offers} itemKey={({ id }) => id}>{offer => <OfferRow offer={offer} onOpen={() => onOffer(offer)} />}</LongList>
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
