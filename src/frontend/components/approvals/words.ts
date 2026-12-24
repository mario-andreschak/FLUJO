import type { TranslationKey } from '@/frontend/i18n';
import type { AskedCall, PermissionScope } from '@/shared/types/approval';

type Translate = (key: TranslationKey, values?: Record<string, string>) => string;

/** What will happen and why a person is asked, in one or two sentences. `app`: the name people see. */
export const whyItAsks = (t: Translate, { tool, app: id, reason, about }: AskedCall, app = id): string =>
  t(`approvals.why.${reason}`, { tool, app: app ?? tool, what: about ?? tool });

/** The command, the folder or the tool that is allowed for good. */
export const whatIsAllowed = ({ only, tool }: Pick<PermissionScope, 'only' | 'tool'>, app?: string): string =>
  only ?? [tool, app].filter(Boolean).join(' · ');

/** What "Always allow here" on this card would allow. */
export function whatAlwaysMeans(t: Translate, always: PermissionScope, app = always.app): string {
  const what = `${t(`approvals.kind.${always.reason}`)} (${whatIsAllowed(always, app)})`;
  return 'folder' in always.place
    ? t('approvals.alwaysMeans.folder', { what, place: always.place.folder })
    : t('approvals.alwaysMeans.chat', { what });
}
