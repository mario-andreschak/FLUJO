'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { LinearProgress, Typography } from '@mui/material';
import ServerAddressField from '@/frontend/components/Settings/ServerAddressField';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { Fold, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import type { LocalAiCapability, LocalAiLoading, LocalAiOffer } from '@/shared/types/model/localAis';
import { answererOfAi, type Answerer } from './answerers';
import { Failed } from './Failed';
import { useSetupServices } from './services';
import { ConnectFailed } from './SignInPages';
import { useDoing } from './useDoing';
import { useLooking } from './useLooking';
import styles from './Setup.module.css';

const OLLAMA_PAGE = 'https://ollama.com/download';

type OnConnected = (answerer: Answerer) => void;

function useGigabytes() {
  const { formatNumber } = useI18n();
  return (bytes: number, digits = 1) => formatNumber(bytes / 1e9, { maximumFractionDigits: digits });
}

/** The AIs that are ready on this computer, each with one click. */
export function LocalRows({ names, about, action = 'chat.connect.use', onConnected }: {
  names: readonly string[];
  about?: string;
  action?: 'chat.connect.use' | 'chat.connect.useAndSend';
  onConnected: OnConnected;
}) {
  const { t } = useI18n();
  const { connectLocal } = useSetupServices();
  const [chosen, setChosen] = useState<string>();
  const connecting = useDoing();
  return (
    <>
      {names.map(name => (
        <li key={name}>
          <span>
            <strong>{name}</strong>
            {about && <span className={styles.value}>{about}</span>}
          </span>
          <QuietButton
            className={styles.wayButton}
            loading={connecting.isBusy && name === chosen}
            disabled={connecting.isBusy && name !== chosen}
            aria-label={`${name}: ${t(action)}`}
            onClick={() => {
              setChosen(name);
              void connecting.run(() => connectLocal(name), ai => onConnected(answererOfAi(ai)));
            }}
          >
            {t(action)}
          </QuietButton>
        </li>
      ))}
      {connecting.failed !== undefined && <li><ConnectFailed reason={connecting.failed} /></li>}
    </>
  );
}

/** Loads one, or joins the loading that is under way, and connects it at the end. */
function LoadingRow({ model, name, onStopped, onFailed, onConnected }: {
  model: string;
  name: string;
  onStopped: () => void;
  onFailed: (reason: string) => void;
  onConnected: OnConnected;
}) {
  const { t } = useI18n();
  const gigabytes = useGigabytes();
  const { loadLocal, stopLocal, connectLocal } = useSetupServices();
  const [now, setNow] = useState<Omit<LocalAiLoading, 'model'>>();
  const isStopping = useRef(false);
  const connected = useEffectEvent(onConnected);
  const failed = useEffectEvent(onFailed);
  useEffect(() => {
    const gone = new AbortController();
    const { signal } = gone;
    void (async () => {
      try {
        await loadLocal(model, setNow, signal);
        const ai = await connectLocal(model);
        if (!signal.aborted) connected(answererOfAi(ai));
      } catch (error) {
        if (!signal.aborted && !isStopping.current) failed(error instanceof Error ? error.message : String(error));
      }
    })();
    return () => gone.abort();
  }, [model, loadLocal, connectLocal]);

  const percent = now && now.loadedBytes / now.totalBytes * 100;
  const text = now
    ? t('chat.connect.local.loaded', { loaded: gigabytes(now.loadedBytes), total: gigabytes(now.totalBytes) })
    : t('chat.connect.local.begins');
  return (
    <li>
      <span>
        <strong>{name}</strong>
        <span className={styles.value}>{text}</span>
        <LinearProgress className={styles.progress} aria-label={name} variant={now ? 'determinate' : 'indeterminate'} value={percent} />
      </span>
      <QuietButton
        className={styles.wayButton}
        onClick={() => {
          isStopping.current = true;
          void stopLocal(model).catch(() => undefined).then(onStopped);
        }}
      >
        {t('chat.connect.local.stop')}
      </QuietButton>
    </li>
  );
}

/** The ones from Ollama's own library that fit this computer. Without `onLoad` one only sees what comes next. */
function Offers({ offers, freeDiskBytes, isMain = false, onLoad }: Pick<LocalAiCapability, 'offers' | 'freeDiskBytes'> & {
  isMain?: boolean;
  onLoad?: (model: string) => void;
}) {
  const { t } = useI18n();
  const gigabytes = useGigabytes();
  const hasRoom = ({ downloadBytes }: LocalAiOffer) => freeDiskBytes === null || freeDiskBytes > downloadBytes;
  const about = (offer: LocalAiOffer) => {
    const download = gigabytes(offer.downloadBytes);
    if (!hasRoom(offer)) return t('chat.connect.local.noRoom', { download, free: gigabytes(freeDiskBytes ?? 0) });
    return t(offer.isQuick ? 'chat.connect.local.quick' : 'chat.connect.local.slow', { download, memory: gigabytes(offer.memoryBytes, 0) });
  };
  return offers.map((offer, index) => {
    const Load = isMain && index === 0 ? MainButton : QuietButton;
    return (
      <li key={offer.model}>
        <span>
          <strong>{offer.name}</strong>
          <span className={styles.value}>{about(offer)}</span>
        </span>
        {onLoad && hasRoom(offer) && (
          <Load
            className={styles.wayButton}
            aria-label={`${offer.name}: ${t('chat.connect.local.load')}`}
            onClick={() => onLoad(offer.model)}
          >
            {t('chat.connect.local.load')}
          </Load>
        )}
      </li>
    );
  });
}

function GetOllama() {
  const { t } = useI18n();
  const { computer, installOllama } = useSetupServices();
  const { value } = useReading('computer', computer);
  const installing = useDoing();
  return (
    <>
      <Typography>{t('chat.connect.local.needsOllama')}</Typography>
      <Failed reason={installing.failed}>{t('chat.connect.local.notInstalled')}</Failed>
      <div className={styles.actions}>
        {value?.canInstall && installing.failed === undefined
          ? <MainButton loading={installing.isBusy} onClick={() => void installing.run(installOllama)}>{t('chat.connect.local.installOllama')}</MainButton>
          : <MainButton href={OLLAMA_PAGE} target="_blank" rel="noreferrer">{t('chat.connect.local.getOllama')}</MainButton>}
      </div>
    </>
  );
}

function OnThisComputer({ local, onOpenFree, onLookAgain, onConnected }: {
  local: LocalAiCapability;
  onOpenFree?: () => void;
  onLookAgain: () => void;
  onConnected: OnConnected;
}) {
  const { t, formatList } = useI18n();
  const gigabytes = useGigabytes();
  const { ollamaReachable, isOllamaHere, installedModels, wholeContext, offers, freeDiskBytes, loading } = local;
  const [chosen, setChosen] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const nameOf = (model: string) => offers.find(offer => offer.model === model)?.name ?? model;
  const loadingModel = chosen ?? (failed === undefined ? loading[0]?.model : undefined);
  const others = offers.filter(({ model }) => !wholeContext.includes(model));
  const load = (model: string) => {
    setFailed(undefined);
    setChosen(model);
  };

  if (ollamaReachable && loadingModel) {
    return (
      <ul className={styles.ways}>
        <LoadingRow
          key={loadingModel}
          model={loadingModel}
          name={nameOf(loadingModel)}
          onStopped={() => { setChosen(undefined); onLookAgain(); }}
          onFailed={reason => { setChosen(undefined); setFailed(reason); }}
          onConnected={onConnected}
        />
      </ul>
    );
  }
  const loadFailed = <Failed reason={failed}>{t('chat.connect.local.loadFailed')}</Failed>;
  if (wholeContext.length) {
    return (
      <>
        <ul className={styles.ways}><LocalRows names={wholeContext} onConnected={onConnected} /></ul>
        {loadFailed}
        {isOllamaHere && others.length > 0 && (
          <Fold title={t('chat.connect.local.another')}>
            <ul className={styles.ways}><Offers offers={others} freeDiskBytes={freeDiskBytes} onLoad={load} /></ul>
          </Fold>
        )}
      </>
    );
  }
  if (!isOllamaHere) {
    return <Typography>{t(ollamaReachable ? 'chat.connect.noLocalFits' : 'chat.connect.localNotRunning', { address: local.ollamaUrl })}</Typography>;
  }
  if (!offers.length) {
    return (
      <>
        <Typography>
          {t('chat.connect.local.tooSmall', { needed: gigabytes(local.leastRamBytes, 0), has: gigabytes(local.totalRamBytes, 0) })}
        </Typography>
        {onOpenFree && <div className={styles.actions}><MainButton onClick={onOpenFree}>{t('chat.connect.startFree')}</MainButton></div>}
      </>
    );
  }
  return (
    <>
      {!ollamaReachable && <GetOllama />}
      {installedModels.length > 0 && <Typography>{t('chat.connect.local.forgetful', { names: formatList(installedModels) })}</Typography>}
      {loadFailed}
      <section className={styles.chooser} aria-label={t('chat.connect.local.fits')}>
        <Typography component="h3" variant="body2" color="textSecondary">
          {t(ollamaReachable ? 'chat.connect.local.fits' : 'chat.connect.local.fitsLater')}
        </Typography>
        <ul className={styles.ways}>
          <Offers offers={offers} freeDiskBytes={freeDiskBytes} isMain onLoad={ollamaReachable ? load : undefined} />
        </ul>
      </section>
    </>
  );
}

/** From nothing to an AI that answers on this computer: the program for it, one that fits, and then the AI itself. */
export function LocalAis({ onOpenFree, onConnected }: {
  /** Opens the way that costs nothing and needs no strong computer. */
  onOpenFree?: () => void;
  onConnected: OnConnected;
}) {
  const { t } = useI18n();
  const { localAis } = useSetupServices();
  const loaded = useReading('local', localAis);
  const [looks, setLooks] = useState(0);
  const lookAgain = async () => {
    await loaded.readAgain();
    setLooks(times => times + 1);
  };
  useLooking(loaded.value !== undefined && !loaded.value.wholeContext.length, async signal => {
    const next = await localAis();
    if (!signal.aborted) loaded.show(next);
    return false;
  });
  return (
    <div className={styles.chooser}>
      <Typography color="textSecondary">{t('chat.connect.localHelp')}</Typography>
      <Loaded from={loaded} failed={t('chat.connect.localNotLoaded')}>
        {local => (
          <>
            <OnThisComputer key={looks} {...{ local, onOpenFree, onConnected }} onLookAgain={lookAgain} />
            <QuietButton className={styles.flush} onClick={lookAgain}>
              {t(loaded.isReadingAgain ? 'common.loading' : 'chat.connect.lookAgain')}
            </QuietButton>
            <Fold title={t('chat.connect.local.elsewhere')} defaultOpen={!local.isOllamaHere && !local.wholeContext.length}>
              <ServerAddressField
                name="FLUJO_OLLAMA_URL"
                label={t('models.wizard.ollamaAddress')}
                help={t('models.wizard.ollamaAddressHelp')}
                placeholder="http://localhost:11434"
                onSaved={lookAgain}
              />
            </Fold>
          </>
        )}
      </Loaded>
    </div>
  );
}
