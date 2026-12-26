import { isDiskFull } from '@/backend/services/backups/layout';
import { refusal, refusalOf } from '@/shared/refusal';

/** The answer when something broke off. What passes by itself says so; everything else keeps the words of the route. */
export function brokeOff(error: unknown, words: string): Response {
  if (refusalOf(error).code === 'PERSONA_RUNTIME_LOCK_TIMEOUT') return Response.json(refusalOf(error), { status: 503 });
  if (isDiskFull(error)) return Response.json({ error: 'There is not enough free space on the disk.' }, { status: 507 });
  return Response.json({ error: words }, { status: 500 });
}
