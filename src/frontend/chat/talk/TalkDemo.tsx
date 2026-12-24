"use client";

import { startTransition, useCallback, useMemo, useRef, useState } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval, useTimeout } from '@/frontend/hooks/timing';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import { ReadingColumn } from './ReadingColumn';
import {
  DEMO_NOW,
  followingAnswers,
  generatedPage,
  shortDemoPage,
  streamedMessage,
} from './demoData';
import type { MessageActionRequest, TalkPage } from './types';
import styles from './TalkDemo.module.css';

type DemoName = 'short' | 'pages' | 'picture' | 'stream' | 'huge';

function demoSettings(name: string): {
  name: DemoName;
  totalTurns: number;
  pageTurns: number;
  initialPage: TalkPage;
  streaming: boolean;
  totalMessages: number;
} {
  if (name === 'pages') {
    return {
      name,
      totalTurns: 5000,
      pageTurns: 30,
      initialPage: generatedPage(4970, 30, 5000),
      streaming: false,
      totalMessages: 10_000,
    };
  }
  if (name === 'huge') {
    return {
      name,
      totalTurns: 50_000,
      pageTurns: 30,
      initialPage: generatedPage(49_970, 30, 50_000),
      streaming: true,
      totalMessages: 100_000,
    };
  }
  if (name === 'stream') {
    return {
      name,
      totalTurns: 50,
      pageTurns: 24,
      initialPage: generatedPage(26, 24, 50),
      streaming: true,
      totalMessages: 100,
    };
  }
  return {
    name: name === 'picture' ? 'picture' : 'short',
    totalTurns: 2,
    pageTurns: 2,
    initialPage: shortDemoPage(false, name === 'picture'),
    streaming: false,
    totalMessages: 4,
  };
}

function streamedText(words: number): string {
  const result: string[] = ['I am writing this answer at two hundred words a second.\n\n'];
  for (let index = 1; index <= words; index += 1) {
    result.push(index % 20 === 0 ? `word${index}.\n\n` : `word${index} `);
  }
  return result.join('');
}

export function TalkDemo({
  demo,
  autostart,
}: {
  demo: string;
  autostart: boolean;
}) {
  const { t } = useI18n();
  const settings = useMemo(() => demoSettings(demo), [demo]);
  const [pages, setPages] = useState<TalkPage[]>([settings.initialPage]);
  const [picture, setPicture] = useState(false);
  const [streamWords, setStreamWords] = useState(0);
  const [streaming, setStreaming] = useState(false);
  const [lastAction, setLastAction] = useState<string>();
  const streamStartRef = useRef<number | undefined>(undefined);
  const streamBaseRef = useRef(0);

  useTimeout(() => {
    setPicture(true);
    setPages([shortDemoPage(true, true)]);
  }, settings.name === 'picture' ? 2500 : null, settings.name);

  const startStreaming = useCallback(() => {
    if (!settings.streaming || streaming) return;
    streamStartRef.current = performance.now();
    streamBaseRef.current = streamWords;
    setStreaming(true);
  }, [settings.streaming, streamWords, streaming]);

  useInterval(() => {
    const now = performance.now();
    const startedAt = streamStartRef.current ?? now;
    const next = Math.min(1400, streamBaseRef.current + Math.floor((now - startedAt) / 5));
    startTransition(() => setStreamWords(next));
    if (next >= 1400) setStreaming(false);
  }, streaming ? 50 : null);

  useTimeout(
    startStreaming,
    autostart && settings.streaming ? 300 : null,
    settings.name,
  );

  const loadPage = useCallback((cursor: string) => {
    const start = Number(cursor);
    if (!Number.isInteger(start)) return;
    const page = generatedPage(start, settings.pageTurns, settings.totalTurns);
    setPages(current => (
      current.some(item => item.id === page.id)
        ? current
        : [...current, page].sort((left, right) => (
            Number(left.id.replace('page-', '')) - Number(right.id.replace('page-', ''))
          ))
    ));
  }, [settings.pageTurns, settings.totalTurns]);

  const liveAnswerCount = settings.name === 'stream'
    ? Math.min(20, Math.floor(streamWords / 10))
    : 0;
  const talkPages = useMemo(() => {
    if (liveAnswerCount === 0) return pages;
    const lastPage = pages.at(-1);
    if (!lastPage) return pages;
    const answers = followingAnswers(liveAnswerCount);
    return pages.map(page => page === lastPage
      ? {
          ...page,
          messages: [...page.messages, ...answers],
          byteSize: page.byteSize + JSON.stringify(answers).length,
        }
      : page);
  }, [liveAnswerCount, pages]);
  const openMessage = settings.name === 'huge'
    ? streamedMessage(streamedText(streamWords), settings.totalTurns)
    : undefined;
  const runEvents = settings.name === 'huge'
    ? [{
        conversationId: 'demo-chat',
        seq: settings.totalTurns * 4 + 1,
        type: 'run:start',
        flowId: 'stream',
        timestamp: DEMO_NOW + 25_000,
      } satisfies ExecutionEvent, {
        conversationId: 'demo-chat',
        seq: settings.totalTurns * 4 + 2,
        type: 'tool:call',
        toolCallId: 'stream-write',
        name: 'write_file',
        args: '{"path":"answer.md"}',
        timestamp: DEMO_NOW + 26_000,
      } satisfies ExecutionEvent]
    : [];
  const handleAction = useCallback((request: MessageActionRequest) => {
    setLastAction(`${request.action}:${request.message.id}`);
  }, []);

  return (
    <main className={styles.page}>
      <div className={styles.testBar} aria-label={t('chat.talk.demo.controls')}>
        <span>
          {t('chat.talk.demo.name', { name: settings.name })}
          {picture ? ` ${t('chat.talk.demo.withPicture')}` : ''}
        </span>
        <span data-testid="loaded-page-count">{pages.length}</span>
        <span data-testid="total-message-count">{settings.totalMessages}</span>
        <span data-testid="stream-word-count">{streamWords}</span>
        {settings.name === 'huge' && !autostart && (
          <button
            type="button"
            data-testid="start-fast-answer"
            onClick={startStreaming}
          >
            {t('chat.talk.demo.startFastAnswer')}
          </button>
        )}
        <span className={styles.lastAction} data-testid="last-message-action">
          {lastAction ?? t('chat.talk.demo.noAction')}
        </span>
      </div>
      <div className={styles.columnHost}>
        <ReadingColumn
          conversationId="demo-chat"
          pages={talkPages}
          openMessage={openMessage}
          runEvents={runEvents}
          totalMessages={settings.totalMessages + liveAnswerCount}
          seenMessageId={settings.name === 'short' ? 'a1' : undefined}
          onLoadBefore={loadPage}
          onLoadAfter={loadPage}
          onMessageAction={handleAction}
        />
      </div>
    </main>
  );
}

export default TalkDemo;
