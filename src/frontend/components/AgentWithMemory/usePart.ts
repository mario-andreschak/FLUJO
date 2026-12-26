"use client";

import { useEffect, useState } from 'react';
import { useReading, type Reading } from '@/frontend/hooks/useReading';
import { useAgentPage } from './AgentContext';

type Query = Record<string, string | number | undefined>;

/** The parts of a query that say something. */
export const queryOf = (query: Query) => new URLSearchParams(
  Object.entries(query).flatMap(([name, value]) => (value === undefined || value === '' ? [] : [[name, String(value)]])),
).toString();

/** A part of what the agent has, as much as is shown. It is read again with the rest of the page; meanwhile the last answer stays. */
export function usePart<Part extends object>(query: Query, read: (query: string) => Promise<Part>): Reading<Part> {
  const { alsoRead } = useAgentPage();
  const part = useReading(queryOf(query), read);
  const { readAgain, value } = part;
  const [last, setLast] = useState(value);
  if (value && value !== last) setLast(value);
  useEffect(() => alsoRead(readAgain), [alsoRead, readAgain]);
  return { ...part, value: value ?? last };
}
