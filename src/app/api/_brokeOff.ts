import { isDiskFull } from '@/utils/transientFileRetry';
import { brokenOff, refusal, RefusedError, type Refusal } from '@/shared/refusal';

const statusOf = (error: unknown, { code }: Refusal): number => {
  if (code === 'PERSONA_RUNTIME_LOCK_TIMEOUT') return 503;
  return code === 'disk-full' ? 507 : error instanceof RefusedError ? error.status : 500;
};

/** The answer of a route when something broke off. What passes by itself says so; everything else keeps the words of the route. */
export function brokeOff(error: unknown, words: string): Response {
  const answer = isDiskFull(error) ? refusal('disk-full', 'There is not enough free space on the disk.') : brokenOff(error, words);
  return Response.json(answer, { status: statusOf(error, answer) });
}
