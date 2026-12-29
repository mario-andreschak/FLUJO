import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { bringBackFiles, countedFiles, stepsOfFile } from '@/backend/services/earlierFiles/changedFiles';
import { chatOfFiles, type FilesOfChatParams } from './chatOfFiles';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBodyOr } from '@/utils/http/jsonBody';
import { assertLocalRequest } from '@/utils/http/localRequest';

/** The files the chat changed, or with `path` what each step made of one of them. */
async function GET_handler(request: NextRequest, context: FilesOfChatParams) {
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const asked = await chatOfFiles(request, context);
  if ('refused' in asked) return asked.refused;
  const path = request.nextUrl.searchParams.get('path');
  return NextResponse.json(path ? { steps: await stepsOfFile(asked, path) } : await countedFiles(asked));
}

const isList = (value: unknown, type: 'string' | 'number') => Array.isArray(value) && value.length > 0 && value.every(one => typeof one === type);

/**
 * Brings `paths` back to how they were before the chat, or before `calls`, the changes the talk names. Without `paths`: all
 * these calls changed, but for what the person may have changed. `again`: the way back these files stayed at before.
 */
async function POST_handler(request: NextRequest, context: FilesOfChatParams) {
  const notLocal = assertLocalRequest(request);
  if (notLocal) return notLocal;
  const locked = await assertUnlocked({ openai: true });
  if (locked) return locked;
  const asked = await chatOfFiles(request, context);
  if ('refused' in asked) return asked.refused;
  const { chat, versions } = asked;
  const { paths, calls, again } = await readJsonBodyOr(request, {}) as { paths?: string[]; calls?: number[]; again?: number };
  const isGiven = [paths === undefined || isList(paths, 'string'), calls === undefined || isList(calls, 'number'), again === undefined || typeof again === 'number', Boolean(paths ?? calls)];
  if (isGiven.includes(false)) {
    return NextResponse.json({ error: 'paths, calls or both name what is brought back' }, { status: 400 });
  }
  return NextResponse.json(await bringBackFiles({ chat, versions, ...(calls ? { calls } : {}) }, { chat, paths, again }));
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
