"use client";

import { useEffect, useState } from 'react';
import { useBatchedCallback } from '@/frontend/hooks/timing';

const SENTENCE_INTERVAL_MS = 3000;

function lastFinishedSentence(text: string): string {
  const matches = text.match(/[^.!?。！？\n]+[.!?。！？](?=\s|$)/g);
  return matches?.at(-1)?.trim() ?? '';
}

export function useSentenceAnnouncements(text: string, immediateStatus?: string): string {
  const [announcement, setAnnouncement] = useState('');
  const publish = useBatchedCallback<string>((sentences) => {
    const latest = sentences.at(-1);
    if (latest !== undefined) setAnnouncement(latest);
  }, SENTENCE_INTERVAL_MS);

  useEffect(() => {
    const sentence = lastFinishedSentence(text);
    if (sentence && sentence !== announcement) publish(sentence);
  }, [announcement, publish, text]);

  return immediateStatus || announcement;
}
