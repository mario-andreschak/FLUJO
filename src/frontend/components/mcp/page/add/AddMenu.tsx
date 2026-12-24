'use client';

import { useState, type ReactNode } from 'react';
import { Stack, Typography } from '@mui/material';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { useLoaded } from '@/frontend/chat/setup/useLoaded';
import ServerLogo from '@/frontend/components/mcp/MCPServerManager/ServerLogo';
import { CutText, Field, GrowingList, ItemRow, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useMoreOnScroll } from '@/frontend/hooks/useMoreOnScroll';
import { mcpService } from '@/frontend/services/mcp';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { getMcpFormat } from '@/utils/mcp/mcpFormats';
import { readPastedSource, type PastedSource } from '@/utils/mcp/pastedSource';
import type { SpotlightCache } from '@/utils/mcp/registry';
import AddFailed from './AddFailed';
import { offerFromMarket, offerOf, type AppOffer, type NewApp } from './offers';
import { useMarket } from './useMarket';

async function readyMade(): Promise<AppOffer[]> {
  const response = await fetch('/api/mcp-registry/spotlight');
  if (!response.ok) throw new Error(String(response.status));
  const { cache } = await response.json() as { cache?: SpotlightCache | null };
  return (cache?.entries ?? []).flatMap(({ result, env }) => result ? [offerFromMarket(result, env)] : []);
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
    <li>
      <ItemRow
        onSelect={onOpen}
        leading={<ServerLogo name={offer.title} config={{ ...offer.choices[0]?.config, source: undefined } as MCPServerConfig} size={32} />}
        primary={offer.title}
        secondary={offer.about && <CutText component="span" variant="body2" color="textSecondary" lines={2}>{offer.about}</CutText>}
        trailing={<ChevronRightRounded fontSize="small" />}
      />
    </li>
  );
}

const shortAddress = (url: string) => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');

/** One field that understands what is pasted into it and searches while the person types. */
export default function AddMenu({ onOffer, onGithub, onApps, onAi, onMyself }: {
  onOffer: (offer: AppOffer) => void;
  onGithub: (repositoryUrl: string) => void;
  /** Adds what was pasted. */
  onApps: (apps: NewApp[], skipped?: string[]) => Promise<void>;
  onAi: (wish: string) => void;
  onMyself: () => void;
}) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const pasted = readPastedSource(text);
  const words = pasted.kind === 'search' ? pasted.text : '';
  const market = useMarket(words);
  const ready = useLoaded(readyMade, 'ready');
  const adding = useDoing();
  const moreRef = useMoreOnScroll(market.more ?? null);
  const lower = words.toLowerCase();
  const readyMatches = ready.value?.filter(({ title, about, origin }) => [title, about, origin].some(part => part?.toLowerCase().includes(lower))) ?? [];
  const isReady = new Set(readyMatches.map(({ id }) => id));
  const offers = market.results.map(result => offerFromMarket(result)).filter(({ id }) => !isReady.has(id));

  const use = () => {
    if (pasted.kind === 'search') return;
    if (pasted.kind === 'github') { onGithub(pasted.repositoryUrl); return; }
    void adding.run(async () => {
      const { apps, skipped, isIncomplete } = await appsIn(pasted);
      if (isIncomplete) onOffer(offerOf(apps[0]));
      else await onApps(apps, skipped);
    });
  };

  return (
    <Stack spacing={2.5} data-tour="add-app">
      <form onSubmit={event => { event.preventDefault(); use(); }}>
        <Field
          autoFocus
          name="wanted"
          label={t('apps.add.field')}
          help={t('apps.add.fieldHelp')}
          multiline
          maxRows={8}
          value={text}
          onChange={event => setText(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); use(); } }}
        />
      </form>
      {pasted.kind !== 'search' && (
        <div role="status">
          <ItemRow
            onSelect={use}
            primary={adding.isBusy ? t('apps.add.adding') : t(`apps.add.pasted.${pasted.kind}`)}
            secondary={pasted.kind === 'github' ? shortAddress(pasted.repositoryUrl) : pasted.kind === 'address' ? shortAddress(pasted.url)
              : pasted.kind === 'command' ? pasted.text : undefined}
            trailing={<ChevronRightRounded fontSize="small" />}
          />
          <AddFailed reason={adding.failed}>{t('apps.add.notUnderstood')}</AddFailed>
        </div>
      )}
      {pasted.kind === 'search' && readyMatches.length > 0 && (
        <Section title={t('apps.add.ready')}>
          <GrowingList items={readyMatches}>{offer => <OfferRow key={offer.id} offer={offer} onOpen={() => onOffer(offer)} />}</GrowingList>
        </Section>
      )}
      {words && (
        <Section title={t('apps.add.market')}>
          <GrowingList items={offers}>{offer => <OfferRow key={offer.id} offer={offer} onOpen={() => onOffer(offer)} />}</GrowingList>
          <Typography role="status" color="textSecondary" sx={{ px: 1 }}>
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
      <div>
        <ItemRow primary={t('apps.add.ai')} secondary={t('apps.add.aiAbout')} trailing={<ChevronRightRounded fontSize="small" />} onSelect={() => onAi(words)} />
        <ItemRow primary={t('apps.add.myself')} secondary={t('apps.add.myselfAbout')} trailing={<ChevronRightRounded fontSize="small" />} onSelect={onMyself} />
      </div>
    </Stack>
  );
}
