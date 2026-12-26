import type { TranslationKey } from '@/frontend/i18n';
import { isAskedFlujoTool } from '@/shared/flujoTools';
import type { AskedCall, PermissionScope } from '@/shared/types/approval';

type Translate = (key: TranslationKey, values?: Record<string, string>) => string;

/** Who loses several files hears how many, or that it is a whole folder. */
function whyOf({ reason, lost }: AskedCall) {
  if (reason !== 'deleteForGood' || !lost) return reason;
  if (lost.isWhole) return 'deleteForGood.folder';
  return lost.count > 1 ? 'deleteForGood.several' : reason;
}

/** What will happen and why a person is asked, in one or two sentences. A question about FLUJO itself says what will happen. `app`: the name people see. */
export function whyItAsks(t: Translate, asked: AskedCall, app = asked.app): string {
  const { tool, reason, about, lost, isDemanded, own } = asked;
  const why = t(`approvals.why.${whyOf(asked)}`, { tool, app: app ?? tool, what: about ?? tool, count: String(lost?.count ?? 1) });
  return [...(own && reason === 'flujo' ? [] : [why]), ...(isDemanded ? [t('approvals.demanded')] : [])].join(' ');
}

/** The command, the folder or the tool that is allowed for good. */
export function whatIsAllowed(t: Translate, { only, reason, tool }: Pick<PermissionScope, 'only' | 'reason' | 'tool'>, app?: string): string {
  if (!only) return reason === 'flujo' && isAskedFlujoTool(tool) ? t(`flujo.does.${tool}`) : [tool, app].filter(Boolean).join(' · ');
  return reason === 'delete' || reason === 'change' ? t('approvals.allOf', { place: only }) : only;
}

/** What "Always allow here" on this card would allow. */
export function whatAlwaysMeans(t: Translate, always: PermissionScope, app = always.app): string {
  const what = `${t(`approvals.kind.${always.reason}`)} (${whatIsAllowed(t, always, app)})`;
  return 'folder' in always.place
    ? t('approvals.alwaysMeans.folder', { what, place: always.place.folder })
    : t('approvals.alwaysMeans.chat', { what });
}
