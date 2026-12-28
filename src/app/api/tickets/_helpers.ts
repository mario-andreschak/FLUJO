import { NextResponse } from 'next/server';
import { currentAccountPrincipal } from '@/backend/services/accounts/context';
import type { Ticket } from '@/shared/types/ticket';

export const json = (body: unknown, status = 200) => NextResponse.json(body, { status });

/** The name of the writer is for others: a person knows the own tickets as "You". */
export function forReader({ authorId, author, ...ticket }: Ticket): Ticket {
  const isOwn = authorId !== undefined && authorId === currentAccountPrincipal()?.userId;
  return { ...ticket, ...(author && !isOwn ? { author } : {}) };
}
