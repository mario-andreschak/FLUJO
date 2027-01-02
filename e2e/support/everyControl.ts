import { expect, type BrowserContext, type Locator, type Page } from '@playwright/test';

export type ControlKind = 'press' | 'switch' | 'checkbox' | 'radio' | 'combobox' | 'field' | 'key';

export interface CollectedControl {
  selectorId: string;
  kind: ControlKind;
  name: string;
  occurrence: number;
  tag: string;
  role: string;
  href?: string;
  shortcut?: string;
  inputType?: string;
  checked?: boolean;
  value?: string;
  opensLayer?: boolean;
  isDelete?: boolean;
  offscreenHash?: boolean;
  needsHover?: boolean;
  contentEditable?: boolean;
}

export interface LeftOutRule {
  name: RegExp;
  where?: RegExp;
  reason: string;
}

/**
 * Controls intentionally not pressed, with their reason:
 * - ends or renews the program
 * - opens a window of the operating system
 * - needs an account outside
 * - locks or switches on sign-in / public exposure (handled by security suite; would lock subsequent pages)
 */
export const LEFT_OUT: readonly LeftOutRule[] = [
  { name: /^(Update now|Restart(?: now)?|Start again|Start version\b)/i, where: /\/settings/, reason: 'ends or renews the program' },
  { name: /^(Take along|Begin empty|Use the data there)$/i, reason: 'moves the data folder and restarts the program' },
  { name: /^(Open folder|Open data folder|Open in (?:Explorer|Finder|file manager))$/i, reason: 'opens a window of the operating system' },
  {
    name: /^(Attach(?: files?)?|Choose files?|Select files?|Add pictures?|Pictures|Choose backup|Select backup file|Upload file)$/i,
    reason: 'opens a window of the operating system',
  },
  { name: /^(Allow(?: browser)? notifications|Enable notifications)$/i, reason: 'opens a window of the operating system' },
  {
    name: /^(Sign in with\b|Continue with GitHub|Connect (?:ChatGPT|Claude|Google)|ChatGPT(?: subscription)?$|Claude subscription|Google Antigravity|Sign in to GitHub|Authorize\b)/i,
    reason: 'needs an account outside',
  },
  { name: /^(Check now|Look for updates)$/i, where: /\/settings/, reason: 'needs an address outside this computer' },
  {
    name: /^(Turn on sign-in|Set (?:a )?password|Change password|Lock(?: now)?|Close for others|Public|Local network)$/i,
    where: /\/settings/,
    reason: 'changes sign-in or network lock (security area)',
  },
];

export interface ControlFault {
  page: string;
  where: string;
  control: string;
  kind: ControlKind;
  problem: string;
}

export interface LeftOutRecord {
  page: string;
  where: string;
  control: string;
  reason: string;
}

export interface WalkSummary {
  pressedByPage: Record<string, number>;
  leftOut: LeftOutRecord[];
  faults: ControlFault[];
}

export function leftOutReason(name: string, address: string): string | undefined {
  for (const rule of LEFT_OUT) {
    if (rule.where && !rule.where.test(address)) continue;
    if (rule.name.test(name.trim())) return rule.reason;
  }
  return undefined;
}

export function isLocalAddress(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (['about:', 'data:', 'blob:'].includes(parsed.protocol)) return true;
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '';
  } catch {
    return true;
  }
}

/** Cuts off every network address outside this computer while leaving loopback traffic untouched. */
export async function cutOffOutsideAddresses(context: BrowserContext): Promise<void> {
  await context.route(url => !isLocalAddress(url.href), route => route.abort());
}

/** Waits for DOM readiness, any mid-transition modal/drawer cleanup, and optionally initial loading indicators. */
export async function settlePage(page: Page, waitForSpinners = true): Promise<void> {
  await page
    .waitForFunction(
      checkSpinners => {
        if (checkSpinners) {
          const spinners = document.querySelectorAll<HTMLElement>(
            '[role="progressbar"]:not([aria-valuenow]), [aria-busy="true"], [role="status"]',
          );
          for (const s of spinners) {
            if (s.getAttribute('role') === 'status') {
              const hasProgress = s.querySelector('.MuiCircularProgress-indeterminate') !== null;
              const statusText = (s.textContent || '').trim();
              const isReadingStatus = /^(Loading|Reading)(?:\s+chats)?(?:…|\.\.\.)?$/i.test(statusText);
              if (!hasProgress && !isReadingStatus) continue;
            }
            if (s.closest('[hidden], [inert], [aria-hidden="true"]')) continue;
            const r = s.getBoundingClientRect();
            if (r.width > 0.5 && r.height > 0.5) return false;
          }
        }
        const activeModals = [
          ...document.querySelectorAll<HTMLElement>(
            '.MuiModal-root:not(.MuiModal-hidden):not([aria-hidden="true"])',
          ),
        ];
        for (const modal of activeModals) {
          const surface = modal.querySelector<HTMLElement>(
            '.MuiPaper-root, [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
          );
          if (!surface) return false;
          const style = window.getComputedStyle(surface);
          if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') < 0.99) {
            return false;
          }
          const r = surface.getBoundingClientRect();
          if (
            r.width <= 0.5 ||
            r.height <= 0.5 ||
            r.right <= 1 ||
            r.left >= window.innerWidth - 1 ||
            r.bottom <= 1 ||
            r.top >= window.innerHeight - 1
          ) {
            return false;
          }
        }
        if (activeModals.length > 0) return true;
        const nonModalLayers = [
          ...document.querySelectorAll<HTMLElement>(
            '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
          ),
        ].filter(el => {
          if (el.closest('[hidden], [inert], [aria-hidden="true"], .MuiModal-root')) return false;
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') < 0.99) {
            return false;
          }
          const r = el.getBoundingClientRect();
          return r.width > 0.5 && r.height > 0.5;
        });
        if (nonModalLayers.length > 0) return true;
        return ![...document.body.children].some(
          el =>
            el.tagName !== 'SCRIPT' &&
            el.getAttribute('aria-hidden') === 'true' &&
            el.querySelector('main, h1, textarea') !== null,
        );
      },
      waitForSpinners,
      { timeout: waitForSpinners ? 2_500 : 1_500 },
    )
    .catch(() => undefined);
}

/** Unfolds closed accordions and <details> inside `scopeSelector` so nested controls are exposed. */
export async function unfoldIn(page: Page, scopeSelector: string): Promise<boolean> {
  const clickClosedOnce = () =>
    page
      .evaluate(sel => {
        const roots = [...document.querySelectorAll<HTMLElement>(sel)];
        if (roots.length === 0) return false;
        let clicked = false;
        const isShown = (el: HTMLElement) => {
          if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0.5 && r.height > 0.5;
        };
        for (const root of roots) {
          const btns = [
            ...root.querySelectorAll<HTMLButtonElement>(
              'button[aria-expanded="false"]:not([aria-haspopup]):not([role="combobox"]):not(:disabled)',
            ),
          ];
          for (const btn of btns) {
            if (btn.closest('li, [role="listitem"], tr, [role="row"]')) continue;
            const btnLabel = (btn.getAttribute('aria-label') || btn.textContent || '').trim();
            if (/^Choose(?:…|\.\.\.)/i.test(btnLabel)) continue;
            if (!isShown(btn)) continue;
            btn.click();
            clicked = true;
          }
          const summaries = [...root.querySelectorAll<HTMLElement>('details:not([open]) > summary')];
          for (const s of summaries) {
            if (!isShown(s)) continue;
            s.click();
            clicked = true;
          }
        }
        return clicked;
      }, scopeSelector)
      .catch(() => false);

  const first = await clickClosedOnce();
  if (!first) return false;
  await settlePage(page, false);
  await clickClosedOnce();
  return true;
}

/** Collects all interactive controls on the active surface, collapsing alike data rows to one representative row. */
export async function collectControls(
  page: Page,
  within: string,
  depth: number,
): Promise<CollectedControl[]> {
  return page.evaluate(
    ([withinSelector, currentDepth]) => {
      document.querySelectorAll<HTMLElement>('[data-walk-id], [data-walk-click-id]').forEach(el => {
        delete el.dataset.walkId;
        delete el.dataset.walkClickId;
      });

      const isShown = (el: Element): boolean => {
        if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
        const target = (el.closest('.MuiButtonBase-root, label') ?? el) as HTMLElement;
        if (typeof target.checkVisibility === 'function' && !target.checkVisibility({ visibilityProperty: true })) {
          return false;
        }
        const rect = target.getBoundingClientRect();
        return rect.width > 0.5 && rect.height > 0.5;
      };

      const isOff = (el: HTMLElement): boolean =>
        el.matches(':disabled, [aria-disabled="true"]') ||
        (el instanceof HTMLInputElement && el.disabled) ||
        (el instanceof HTMLTextAreaElement && el.disabled) ||
        (el instanceof HTMLSelectElement && el.disabled) ||
        (el instanceof HTMLButtonElement && el.disabled);

      const isLayerShown = (el: HTMLElement): boolean => {
        if (!isShown(el)) return false;
        const style = window.getComputedStyle(el);
        if (parseFloat(style.opacity || '1') < 0.05) return false;
        if (el.closest('.MuiModal-root')) {
          const r = el.getBoundingClientRect();
          if (r.right <= 1 || r.left >= window.innerWidth - 1 || r.bottom <= 1 || r.top >= window.innerHeight - 1) {
            return false;
          }
        }
        return true;
      };

      const visibleLayers = (sel: string) =>
        [...document.querySelectorAll<HTMLElement>(sel)].filter(el => isLayerShown(el));

      const menus = visibleLayers('[role="menu"], [role="listbox"]');
      const dialogs = visibleLayers('[role="dialog"], [role="alertdialog"], .MuiModal-root .MuiDrawer-paper');
      let roots: HTMLElement[];
      if (menus.length > 0) {
        roots = [menus[menus.length - 1]];
      } else if (dialogs.length > 0 && (currentDepth > 0 || withinSelector === 'main')) {
        roots = [dialogs[dialogs.length - 1]];
      } else {
        roots = [...document.querySelectorAll<HTMLElement>(withinSelector)].filter(el => isShown(el));
      }

      const SELECTOR = [
        '[role="switch"]',
        'input[type="checkbox"]',
        '[role="checkbox"]',
        'input[type="radio"]',
        '[role="radio"]',
        'select',
        '[role="combobox"]',
        'textarea',
        '[contenteditable="true"]',
        '[role="textbox"]',
        '[role="searchbox"]',
        '[role="spinbutton"]',
        'input:not([type="hidden"]):not([type="file"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="range"])',
        'button',
        '[role="button"]',
        'a[href]',
        'summary',
        '[role="tab"]',
        '[role="menuitem"]',
        '[role="menuitemradio"]',
        '[role="menuitemcheckbox"]',
        '[role="option"]',
      ].join(', ');

      const classify = (el: HTMLElement): ControlKind | null => {
        const role = (el.getAttribute('role') || '').toLowerCase();
        const tag = el.tagName.toLowerCase();
        const type = (el.getAttribute('type') || '').toLowerCase();
        if (role === 'switch') return 'switch';
        if (role === 'combobox' || tag === 'select') return 'combobox';
        if ((tag === 'input' || tag === 'textarea') && el.closest('[role="combobox"]') && el.getAttribute('role') !== 'combobox') {
          return null;
        }
        if (type === 'checkbox' || role === 'checkbox') return 'checkbox';
        if (type === 'radio' || role === 'radio') return 'radio';
        if (
          tag === 'textarea' ||
          el.getAttribute('contenteditable') === 'true' ||
          role === 'textbox' ||
          role === 'searchbox' ||
          role === 'spinbutton' ||
          (tag === 'input' && !['checkbox', 'radio', 'file', 'hidden', 'button', 'submit', 'reset', 'range'].includes(type))
        ) {
          if ((el as HTMLInputElement).readOnly) return null;
          return 'field';
        }
        return 'press';
      };

      const labelOf = (el: HTMLElement): string => {
        const ariaLabel = el.getAttribute('aria-label')?.trim();
        if (ariaLabel) return ariaLabel.split('\n')[0].trim().slice(0, 80);
        const labelledBy = el.getAttribute('aria-labelledby');
        if (labelledBy) {
          const joined = labelledBy
            .split(/\s+/)
            .map(id => document.getElementById(id)?.textContent?.trim() ?? '')
            .filter(Boolean)
            .join(' ')
            .trim();
          if (joined) return joined.split('\n')[0].trim().slice(0, 80);
        }
        if (el.id) {
          const explicit = document.querySelector<HTMLElement>(`label[for="${CSS.escape(el.id)}"]`);
          if (explicit?.innerText?.trim()) return explicit.innerText.split('\n')[0].trim().slice(0, 80);
        }
        const wrappingLabel = el.closest('label');
        if (wrappingLabel?.innerText?.trim()) return wrappingLabel.innerText.split('\n')[0].trim().slice(0, 80);
        const placeholder = el.getAttribute('placeholder')?.trim();
        if (placeholder) return placeholder.slice(0, 80);
        const title = el.getAttribute('title')?.trim();
        const rowPrimary = el.querySelector<HTMLElement>('[data-row-text]')?.innerText;
        if (rowPrimary?.trim()) return rowPrimary.split('\n')[0].trim().slice(0, 80);
        const text = (el.innerText || el.textContent || '').split('\n').map(s => s.trim()).find(Boolean) ?? '';
        if (text) return text.slice(0, 80);
        if (title) return title.slice(0, 80);
        return (el.getAttribute('name') || el.getAttribute('role') || el.tagName.toLowerCase()).slice(0, 80);
      };

      const candidates: HTMLElement[] = [];
      for (const root of roots) {
        if (root.matches(SELECTOR)) candidates.push(root);
        for (const el of root.querySelectorAll<HTMLElement>(SELECTOR)) {
          if (!candidates.includes(el)) candidates.push(el);
        }
      }

      const active = candidates.filter(el => {
        if (!isShown(el) || isOff(el)) return false;
        if (el.getAttribute('role') === 'tab' && el.getAttribute('aria-selected') === 'true') return false;
        if (el.getAttribute('role') === 'option' && el.getAttribute('aria-selected') === 'true') return false;
        if (el.matches('button[aria-current]:not([aria-current="false"]), a[aria-current="true"]')) return false;
        if (el instanceof HTMLInputElement && el.type === 'radio' && el.checked) return false;
        if (el.getAttribute('role') === 'radio' && el.getAttribute('aria-checked') === 'true') return false;
        const kind = classify(el);
        return kind !== null;
      });

      const ROW_SEL =
        '[data-chat], [data-model-id], [data-automation-id], .react-flow__node, tbody tr, table [role="row"], li, [role="listitem"], label.MuiFormControlLabel-root';
      const rowSignatureCache = new Map<Element, string>();
      const firstRowBySig = new Map<string, Element>();
      const seenOptionLists = new Set<Element>();

      const totalDataListItems = roots.reduce(
        (sum, r) => sum + r.querySelectorAll('li:has([data-row-text])').length,
        0,
      );

      const findRepeatingUnit = (el: HTMLElement): { row: Element; minSiblings: number } | null => {
        const explicit = el.closest(ROW_SEL);
        if (explicit && explicit.parentElement) return { row: explicit, minSiblings: 2 };
        let node: HTMLElement | null = el;
        while (node && node.parentElement && !roots.includes(node)) {
          const parent: HTMLElement = node.parentElement;
          const currentTag = node.tagName;
          const sameTagSiblings = [...parent.children].filter(c => c.tagName === currentTag);
          if (sameTagSiblings.length >= 4) return { row: node, minSiblings: 4 };
          node = parent;
        }
        return null;
      };

      const isDuplicateAlikeRow = (el: HTMLElement): boolean => {
        const isHashAnchor = el.tagName === 'A' && (el.getAttribute('href') || '').startsWith('#');
        if (!isHashAnchor && el.closest('nav')) return false;
        if (el.closest('[role="menu"], [role="tablist"]')) return false;
        if (el.matches('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="tab"]')) {
          return false;
        }
        if (el.matches('[role="option"]')) {
          const list = el.closest('[role="listbox"]');
          if (!list) return false;
          if (seenOptionLists.has(list)) return true;
          seenOptionLists.add(list);
          return false;
        }
        const unit = findRepeatingUnit(el);
        const rowParent = unit?.row.parentElement;
        if (!unit || !rowParent) return false;
        const { row, minSiblings } = unit;
        const isEntityAttr =
          row.matches('[data-chat], [data-model-id], [data-automation-id], .react-flow__node, tbody tr') ||
          (row.tagName === 'LI' && totalDataListItems >= 2 && row.querySelector('[data-row-text]') !== null);
        const siblings = [...rowParent.children].filter(sib => sib.tagName === row.tagName);
        if (!isEntityAttr && siblings.length < minSiblings) return false;
        const areButtonsSideBySide = row === el && siblings.length <= 8;
        if (areButtonsSideBySide) return false;

        let sig = rowSignatureCache.get(row);
        if (!sig) {
          const rowControls = active.filter(c => row.contains(c));
          if (!isEntityAttr && rowControls.length === 1 && siblings.length <= 6 && row.closest('[aria-label="Groups"], aside')) {
            return false;
          }
          const flowKind = row.classList.contains('react-flow__node')
            ? [...row.classList].find(cls => cls.startsWith('react-flow__node-')) ?? ''
            : '';
          sig = `${row.tagName.toLowerCase()}:${flowKind}::${rowControls
            .map(c => `${classify(c)}:${c.tagName.toLowerCase()}:${c.getAttribute('role') || ''}`)
            .join('|')}`;
          rowSignatureCache.set(row, sig);
        }
        const first = firstRowBySig.get(sig);
        if (!first) {
          firstRowBySig.set(sig, row);
          return false;
        }
        return first !== row;
      };

      const filtered: HTMLElement[] = [];
      for (const el of active) {
        if (isDuplicateAlikeRow(el)) continue;
        filtered.push(el);
      }

      const counts = new Map<string, number>();
      const out: CollectedControl[] = [];
      filtered.forEach((el, index) => {
        const kind = classify(el)!;
        const name = labelOf(el);
        const occKey = `${kind}::${name}`;
        const occurrence = counts.get(occKey) ?? 0;
        counts.set(occKey, occurrence + 1);
        const id = String(index);
        el.dataset.walkId = id;
        const clickEl =
          kind === 'switch' || kind === 'checkbox' || kind === 'radio'
            ? ((el.closest('label, .MuiButtonBase-root') as HTMLElement | null) ?? el)
            : el;
        clickEl.dataset.walkClickId = id;
        const role = (el.getAttribute('role') || '').toLowerCase();
        const tag = el.tagName.toLowerCase();
        const href = el instanceof HTMLAnchorElement ? el.getAttribute('href') ?? undefined : undefined;
        const rect = el.getBoundingClientRect();
        const offscreenHash = Boolean(tag === 'a' && href?.startsWith('#') && (rect.bottom <= 0 || rect.right <= 0));
        const needsHover =
          el.getAttribute('data-part') === 'more' || window.getComputedStyle(el).opacity === '0';
        const contentEditable = el.getAttribute('contenteditable') === 'true';
        const checked =
          el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')
            ? el.checked
            : el.getAttribute('aria-checked') === 'true'
              ? true
              : el.getAttribute('aria-checked') === 'false'
                ? false
                : undefined;
        const value =
          el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
            ? el.value
            : kind === 'combobox'
              ? (el.innerText || el.textContent || '').trim()
              : el.getAttribute('contenteditable') === 'true'
                ? (el.innerText || '').trim()
                : undefined;
        const opensLayer =
          Boolean(el.getAttribute('aria-haspopup')) ||
          kind === 'combobox' ||
          /…$|\.\.\.$|^(More\b|Actions for\b|New\b|Add\b|Create\b|Filter\b|Whole setup|Who answers|Apps|Folder|Save as agent|Go back to here|Recently deleted|See all)/i.test(
            name,
          );
        const isDelete =
          /^Delete\b/i.test(name) && !/permanently|for good|earlier file states/i.test(name);

        out.push({
          selectorId: id,
          kind,
          name,
          occurrence,
          tag,
          role,
          href,
          inputType: el instanceof HTMLInputElement ? el.type : undefined,
          checked,
          value,
          opensLayer,
          isDelete,
          offscreenHash,
          needsHover,
          contentEditable,
        });

        const shortcut = el.getAttribute('aria-keyshortcuts')?.trim();
        if (shortcut && currentDepth === 0 && !shortcut.startsWith('Arrow')) {
          const keyName = `${name} [${shortcut}]`;
          const keyOcc = counts.get(`key::${keyName}`) ?? 0;
          counts.set(`key::${keyName}`, keyOcc + 1);
          out.push({
            selectorId: id,
            kind: 'key',
            name: keyName,
            occurrence: keyOcc,
            tag,
            role,
            shortcut,
          });
        }
      });

      return out;
    },
    [within, depth] as const,
  );
}

interface PageInspection {
  url: string;
  pathname: string;
  layerCount: number;
  dataPageCount: number;
  layerSig: string;
  domSig: string;
  activeInField: boolean;
  isEmpty: boolean;
  hasFatalScreen: boolean;
  hasWayOn: boolean;
  hasWaitingSign: boolean;
  hasTransitioningModal: boolean;
  hasOrphanedAriaHidden: boolean;
  visibleGuidance: string;
}

export async function inspectPage(page: Page): Promise<PageInspection> {
  return page.evaluate(() => {
    const isShown = (el: Element): boolean => {
      if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
      const html = el as HTMLElement;
      if (typeof html.checkVisibility === 'function' && !html.checkVisibility({ visibilityProperty: true })) {
        return false;
      }
      const r = html.getBoundingClientRect();
      return r.width > 0.5 && r.height > 0.5;
    };

    const isLayerShown = (el: HTMLElement): boolean => {
      if (!isShown(el)) return false;
      const style = window.getComputedStyle(el);
      if (parseFloat(style.opacity || '1') < 0.05) return false;
      if (el.closest('.MuiModal-root')) {
        const r = el.getBoundingClientRect();
        if (r.right <= 1 || r.left >= window.innerWidth - 1 || r.bottom <= 1 || r.top >= window.innerHeight - 1) {
          return false;
        }
      }
      return true;
    };

    const layers = [
      ...document.querySelectorAll<HTMLElement>(
        '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], .MuiModal-root .MuiDrawer-paper',
      ),
    ].filter(isLayerShown);
    const hasTransitioningModal = [
      ...document.querySelectorAll<HTMLElement>(
        '.MuiModal-root:not(.MuiModal-hidden):not([aria-hidden="true"])',
      ),
    ].some(modal => {
      const surface = modal.querySelector<HTMLElement>(
        '.MuiPaper-root, [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
      );
      if (!surface) return true;
      const style = window.getComputedStyle(surface);
      if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') < 0.99) {
        return true;
      }
      const r = surface.getBoundingClientRect();
      return (
        r.width <= 0.5 ||
        r.height <= 0.5 ||
        r.right <= 1 ||
        r.left >= window.innerWidth - 1 ||
        r.bottom <= 1 ||
        r.top >= window.innerHeight - 1
      );
    });
    const hasOrphanedAriaHidden =
      layers.length === 0 &&
      [...document.body.children].some(
        el =>
          el.tagName !== 'SCRIPT' &&
          el.getAttribute('aria-hidden') === 'true' &&
          el.querySelector('main, h1, textarea') !== null,
      );
    const dataPages = [...document.querySelectorAll<HTMLElement>('[role="dialog"] [data-page]:not([hidden])')].filter(isShown);
    const layerSig = [
      ...layers.map(l => `${l.getAttribute('role')}:${l.getAttribute('aria-label') || l.querySelector('h1,h2,h3')?.textContent?.trim() || l.innerText.slice(0, 40)}`),
      `pages:${document.querySelectorAll('[role="dialog"] [data-page]').length}:${dataPages.map(p => p.querySelector('h1,h2,h3')?.textContent?.trim() || p.innerText.slice(0, 30)).join(',')}`,
    ].join('||');

    const stateAttrs = [...document.querySelectorAll<HTMLElement>('button, input, textarea, select, details, [role]:not([role="tooltip"]), [aria-current]')]
      .filter(isShown)
      .map(el => {
        const val =
          el instanceof HTMLInputElement
            ? `${el.type}:${el.checked}:${el.value}`
            : el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
              ? el.value
              : '';
        return [
          el.tagName,
          el.getAttribute('aria-expanded'),
          el.getAttribute('aria-selected'),
          el.getAttribute('aria-checked'),
          el.getAttribute('aria-pressed'),
          el.getAttribute('aria-current'),
          el instanceof HTMLDetailsElement ? String(el.open) : '',
          val,
        ].join(':');
      })
      .join('|');

    const hints = [...document.querySelectorAll<HTMLElement>('[role="tooltip"]')].map(hint => hint.innerText).filter(Boolean);
    const bodyText = hints
      .reduce((text, hint) => {
        const at = text.lastIndexOf(hint);
        return at < 0 ? text : text.slice(0, at) + text.slice(at + hint.length);
      }, document.body?.innerText ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    const scrollSig = [...document.querySelectorAll('*')].map(el => Math.round(el.scrollTop)).filter(Boolean).join(',');
    const domSig = `${bodyText.slice(0, 2500)}::${bodyText.length}::${stateAttrs}::${scrollSig}`;

    const active = document.activeElement as HTMLElement | null;
    const activeRole = (active?.getAttribute('role') || '').toLowerCase();
    const activeTag = (active?.tagName || '').toLowerCase();
    const activeInField = Boolean(
      active &&
        (activeTag === 'textarea' ||
          active.getAttribute('contenteditable') === 'true' ||
          ['textbox', 'searchbox', 'spinbutton'].includes(activeRole) ||
          (activeTag === 'input' && !['checkbox', 'radio', 'button', 'submit', 'hidden', 'file'].includes(active.getAttribute('type') || ''))),
    );

    const hasCanvasOrWorld = Boolean(document.querySelector('canvas, [data-flujo-avatar-panel], video'));
    const isEmpty = bodyText.length === 0 && !hasCanvasOrWorld;
    const hasFatalScreen = /Application error: a client-side exception has occurred|Unhandled Runtime Error/i.test(bodyText);

    const interactive = [
      ...document.querySelectorAll<HTMLElement>(
        'button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), summary, [role="button"]:not([aria-disabled="true"]), [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="tab"], [role="combobox"], [role="switch"], [role="checkbox"], [role="radio"]',
      ),
    ].filter(isShown);
    const hasWayOn = interactive.length > 0;

    const waitingEls = [
      ...document.querySelectorAll<HTMLElement>(
        '[role="progressbar"]:not([aria-valuenow]), [aria-busy="true"], [role="status"]',
      ),
    ].filter(el => {
      if (el.getAttribute('role') === 'status' && !el.querySelector('.MuiCircularProgress-indeterminate')) {
        return false;
      }
      return isShown(el);
    });
    const hasWaitingSign = waitingEls.length > 0;

    const alerts = [
      ...document.querySelectorAll<HTMLElement>(
        '[role="alert"], .MuiAlert-root, .MuiFormHelperText-root.Mui-error, [role="status"], [role="dialog"] ol, [role="dialog"] p',
      ),
    ]
      .filter(isShown)
      .map(el => (el.innerText || el.textContent || '').trim())
      .filter(Boolean);
    const hasGoneHeading = /was deleted\.|does not exist any more\./i.test(
      document.querySelector('main h1, main h2')?.textContent ?? '',
    );
    const invalidFields = [...document.querySelectorAll<HTMLElement>('[aria-invalid="true"]')].filter(isShown).length;
    const visibleGuidance = [...alerts, invalidFields > 0 ? 'invalid-field' : '', hasGoneHeading ? 'gone-state' : '']
      .filter(Boolean)
      .join(' | ');

    return {
      url: window.location.href,
      pathname: window.location.pathname,
      layerCount: layers.length,
      dataPageCount: document.querySelectorAll('[role="dialog"] [data-page]').length,
      layerSig,
      domSig,
      activeInField,
      isEmpty,
      hasFatalScreen,
      hasWayOn,
      hasWaitingSign,
      hasTransitioningModal,
      hasOrphanedAriaHidden,
      visibleGuidance,
    };
  });
}

export interface StepRef {
  kind: ControlKind;
  name: string;
  occurrence: number;
}

/** A press that opened something above the page, and what stood there then. */
interface WayStep extends StepRef {
  opens: string;
}

const kindsOfLayers = (layers: string): string => layers.split('||').map(layer => layer.split(':')[0]).join();

/** A menu closes before the window chosen in it stands there, so a change alone does not say that the window is open. */
const isOpened = ({ opens }: WayStep, before: string, now: string): boolean =>
  now === opens || (now !== before && kindsOfLayers(now) === kindsOfLayers(opens));

export async function findMarkedControl(
  page: Page,
  within: string,
  depth: number,
  target: StepRef,
): Promise<{ locator: Locator; meta: CollectedControl } | null> {
  const controls = await collectControls(page, within, depth);
  const exact =
    controls.find(c => c.kind === target.kind && c.name === target.name && c.occurrence === target.occurrence) ??
    controls.find(c => c.kind === target.kind && c.name === target.name);
  if (!exact) return null;
  return {
    locator: page.locator(`[data-walk-id="${exact.selectorId}"]`).first(),
    meta: exact,
  };
}

async function findControlWhenReady(
  page: Page,
  within: string,
  depth: number,
  target: StepRef,
  unfoldSel?: string,
): Promise<{ locator: Locator; meta: CollectedControl } | null> {
  const immediate = await findMarkedControl(page, within, depth, target);
  if (immediate) return immediate;
  let found: { locator: Locator; meta: CollectedControl } | null = null;
  await expect
    .poll(
      async () => {
        if (unfoldSel) {
          await unfoldIn(page, unfoldSel);
        }
        found = await findMarkedControl(page, within, depth, target);
        return found !== null;
      },
      { timeout: 2_500, intervals: [50, 100, 250] },
    )
    .toBe(true)
    .catch(() => undefined);
  return found;
}

const pressedPartOf = (page: Page, meta: CollectedControl) => page.locator(`[data-walk-click-id="${meta.selectorId}"]`).first();

/** Scrolls to the control and puts the mouse on it. What that changes on the page is not what the press does. */
async function goToControl(page: Page, { locator, meta }: { locator: Locator; meta: CollectedControl }): Promise<void> {
  if (meta.offscreenHash) return;
  if (meta.needsHover) {
    const row = locator.locator('xpath=ancestor::*[@data-chat or @data-message or self::li][1]');
    await row.first().hover({ timeout: 1_500 }).catch(() => undefined);
  }
  await pressedPartOf(page, meta).hover({ timeout: 2_000 }).catch(() => undefined);
  await page.evaluate(() => new Promise(drawn => requestAnimationFrame(() => requestAnimationFrame(drawn))));
}

/** What is changed in a form is saved with the button of the form, not before. */
const waitsForItsForm = (control: Locator): Promise<boolean> =>
  control.evaluateAll(found => found.some(el => el.closest('form')?.querySelector('button[type="submit"]:not(:disabled)')));

async function clickToggleOrControl(page: Page, locator: Locator, meta: CollectedControl): Promise<void> {
  if (meta.offscreenHash) {
    await locator.focus();
    await locator.press('Enter');
    return;
  }
  await goToControl(page, { locator, meta });
  await pressedPartOf(page, meta).click({ timeout: 5_000 });
}

export interface PlaceWalkOptions {
  open: (page: Page) => Promise<void>;
  within?: string;
  unfoldSelector?: string;
  skipUnfold?: boolean;
  dedupeScope?: string;
  /** Optional extra shortcut keys to press on this page (e.g. ['Control+f']). */
  extraKeys?: readonly string[];
  /** Optional deterministic top-level control shard for parallel isolated lanes. */
  shard?: { index: number; count: number };
  /** Hears of every control, so whoever limits the time knows that the walk moves. */
  onPress?: () => void;
}

function stableShardOf(key: string, count: number): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % count;
}

const PROTECTED_FIXTURE_VALUES = new Set([
  'Claude',
  'Fast GPT',
  'Feature HTTP fixture',
  'Feature SSE fixture',
  'Weekly report',
  'Folder helper',
  'Ticket triage',
  'Morning news',
  'Weekly letter',
  'journey-stub',
  'stand-in-fast',
]);

function sampleValueFor(meta: CollectedControl): string {
  const current = (meta.value ?? '').trim();
  if (meta.inputType === 'number' || meta.role === 'spinbutton' || /^\d+$/.test(current)) {
    return current === '42' ? '48' : '42';
  }
  if (meta.inputType === 'date') return '2026-12-20';
  if (meta.inputType === 'time') return '09:30';
  if (meta.inputType === 'url') return 'http://127.0.0.1:4299/v1';
  if (meta.inputType === 'email') return 'check@example.test';
  if (current.length > 0 && current.length < 50) {
    return current.endsWith(' check') ? current.slice(0, -6) : `${current} check`;
  }
  return 'Walk check text';
}

function isWriteMethod(method: string): boolean {
  return ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase());
}

function normEntityDedupe(name: string): string {
  return name.replace(
    /\b(Claude|Fast GPT|Feature HTTP fixture|Feature SSE fixture|Weekly report|Folder helper|Ticket triage|Morning news|Office folder watch|Weekly letter)\b/g,
    '<item>',
  );
}

export async function walkPlaceControls(
  page: Page,
  context: BrowserContext,
  address: string,
  options: PlaceWalkOptions,
  summary: WalkSummary,
  seenGlobal: Set<string>,
): Promise<void> {
  const within = options.within ?? 'main';
  const unfoldSel = options.unfoldSelector ?? 'main';
  summary.pressedByPage[address] ??= 0;
  let clipboardDirty = true;

  const layersNow = async (): Promise<string> => inspectPage(page).then(({ layerSig }) => layerSig, () => '');

  const openFresh = async (way: readonly WayStep[]): Promise<boolean> => {
    try {
      await options.open(page);
    } catch (err) {
      if (String(err).includes('ERR_ABORTED')) {
        await options.open(page);
      } else {
        throw err;
      }
    }
    await settlePage(page, true);
    const hasTour = await page
      .evaluate(() =>
        Boolean(
          document.querySelector('button[aria-label="Close tour"], button[aria-label="Continue tutorial later"]'),
        ),
      )
      .catch(() => false);
    if (hasTour) {
      const tourDismiss = page
        .locator('button[aria-label="Close tour"], button[aria-label="Continue tutorial later"]')
        .first();
      await tourDismiss.click({ timeout: 2_000 }).catch(() => undefined);
      await expect(tourDismiss).toBeHidden({ timeout: 3_000 }).catch(() => undefined);
      await settlePage(page, false);
    }
    if (!options.skipUnfold) {
      if (await unfoldIn(page, unfoldSel)) {
        await settlePage(page, false);
      }
    }
    for (const [depth, step] of way.entries()) {
      const stepUnfold = !options.skipUnfold ? (depth > 0 ? '[role="dialog"]' : unfoldSel) : undefined;
      const found = await findControlWhenReady(page, within, depth, step, stepUnfold);
      if (!found) return false;
      const beforeLayers = await layersNow();
      const clicked = await clickToggleOrControl(page, found.locator, found.meta).then(() => true, () => false);
      if (!clicked) return false;
      await expect
        .poll(async () => isOpened(step, beforeLayers, await layersNow()), { timeout: 2_000, intervals: [25, 50, 100, 200] })
        .toBe(true)
        .catch(() => undefined);
      await settlePage(page, true);
      if (!options.skipUnfold) {
        const shouldUnfoldDialog = await page
          .evaluate(
            () =>
              document.querySelector('[role="dialog"], [role="alertdialog"]') !== null &&
              document.querySelector('[role="menu"], [role="listbox"]') === null,
          )
          .catch(() => false);
        if (shouldUnfoldDialog && (await unfoldIn(page, '[role="dialog"]'))) {
          await settlePage(page, false);
        }
      }
    }
    return true;
  };

  const recordFault = (where: string, ctrl: StepRef, problem: string) => {
    summary.faults.push({
      page: address,
      where,
      control: ctrl.name,
      kind: ctrl.kind,
      problem,
    });
  };

  const walkWay = async (way: readonly WayStep[]): Promise<void> => {
    const depth = way.length;
    if (!(await openFresh(way))) return;
    let pageIsFresh = true;
    const initialPathname = new URL(page.url()).pathname;
    const discovered = await collectControls(page, within, depth);
    const controls: CollectedControl[] = [
      ...discovered,
      ...(depth === 0
        ? (options.extraKeys ?? []).map((key, idx) => ({
            selectorId: `extra-key-${idx}`,
            kind: 'key' as const,
            name: `Key [${key}]`,
            occurrence: 0,
            tag: 'window',
            role: 'shortcut',
            shortcut: key,
          }))
        : []),
    ];

    const controlSig = controls.map(c => `${c.kind}:${c.name}`).join('|');
    const scope = options.dedupeScope ?? initialPathname;
    const layerPlaceKey = `${scope}::${depth}::${controlSig}`;
    const currentLayerSig =
      depth > 0 || within === '[role="dialog"]' ? (await inspectPage(page)).layerSig : '';
    if (depth === 0 && within === '[role="dialog"]') {
      seenGlobal.add(`dialog::${controlSig}`);
      if (currentLayerSig) seenGlobal.add(`layer::${currentLayerSig}`);
    }
    if (
      depth > 0 &&
      (seenGlobal.has(`place::${layerPlaceKey}`) ||
        seenGlobal.has(`dialog::${controlSig}`) ||
        (Boolean(currentLayerSig) && seenGlobal.has(`layer::${currentLayerSig}`)))
    ) {
      return;
    }
    if (depth > 0) seenGlobal.add(`place::${layerPlaceKey}`);

    for (const ctrl of controls) {
      if (depth === 0 && options.shard && options.shard.count > 1) {
        const shardKey = `${ctrl.kind}:${normEntityDedupe(ctrl.name)}:${ctrl.occurrence}`;
        if (stableShardOf(shardKey, options.shard.count) !== options.shard.index) {
          continue;
        }
      }
      const where = [address, ...way.map(w => w.name), ctrl.name].join(' › ');
      const dedupeKey = [
        scope,
        ...way.map(w => normEntityDedupe(w.name)),
        ctrl.kind,
        normEntityDedupe(ctrl.name),
        String(ctrl.occurrence),
      ].join('\n');
      if (seenGlobal.has(dedupeKey)) continue;
      seenGlobal.add(dedupeKey);

      const skippedReason = leftOutReason(ctrl.name, address);
      if (skippedReason) {
        summary.leftOut.push({ page: address, where, control: ctrl.name, reason: skippedReason });
        continue;
      }

      if (pageIsFresh) {
        pageIsFresh = false;
      } else if (!(await openFresh(way))) {
        continue;
      }

      let target: { locator: Locator; meta: CollectedControl } | null = null;
      if (ctrl.kind !== 'key') {
        const ctrlUnfold = !options.skipUnfold ? (depth > 0 ? '[role="dialog"]' : unfoldSel) : undefined;
        target = await findControlWhenReady(page, within, depth, ctrl, ctrlUnfold);
        if (!target) continue;
      }

      if (clipboardDirty) {
        await page.evaluate(() => navigator.clipboard?.writeText('').catch(() => undefined)).catch(() => undefined);
        clipboardDirty = false;
      }
      if (target) await goToControl(page, target);
      const before = await inspectPage(page);

      const pageErrors: string[] = [];
      const consoleErrors: string[] = [];
      const requestsOut: Array<{ method: string; url: string }> = [];
      const pendingWrites: Promise<unknown>[] = [];
      const badResponses: Array<{ status: number; method: string; url: string }> = [];
      let downloads = 0;
      let fileChoosers = 0;
      let popups = 0;

      const onPageError = (err: Error) => pageErrors.push(err.message || String(err));
      const onConsole = (msg: import('@playwright/test').ConsoleMessage) => {
        if (msg.type() !== 'error') return;
        const text = msg.text();
        if (/^Failed to load resource: net::ERR_/i.test(text)) return;
        if (/^Failed to load resource: the server responded with a status of \d+/i.test(text)) return;
        consoleErrors.push(text.slice(0, 240));
      };
      const onRequest = (req: import('@playwright/test').Request) => {
        requestsOut.push({ method: req.method(), url: req.url() });
        if (isWriteMethod(req.method()) && isLocalAddress(req.url())) {
          pendingWrites.push(req.response().catch(() => undefined));
        }
      };
      const onResponse = (res: import('@playwright/test').Response) => {
        if (!isLocalAddress(res.url())) return;
        if (res.status() === 409 && res.url().includes('/api/model/subscriptions')) return;
        if (res.status() === 503 && res.url().includes('/api/telemetry/daily-active')) return;
        if (res.status() >= 400) {
          badResponses.push({ status: res.status(), method: res.request().method(), url: res.url() });
        }
      };
      const onDownload = () => { downloads += 1; };
      const onFileChooser = () => { fileChoosers += 1; };
      const onPopup = (popup: Page) => {
        popups += 1;
        void popup.close().catch(() => undefined);
      };

      page.on('pageerror', onPageError);
      page.on('console', onConsole);
      page.on('request', onRequest);
      page.on('response', onResponse);
      page.on('download', onDownload);
      page.on('filechooser', onFileChooser);
      context.on('page', onPopup);

      let openedDeeperLayer = false;
      let opens = '';
      try {
        summary.pressedByPage[address] += 1;
        options.onPress?.();
        let typedValue: string | undefined;
        const originalValue = target?.meta.value ?? '';
        const originalChecked = target?.meta.checked;

        if (ctrl.kind === 'key') {
          await page.keyboard.press(ctrl.shortcut!);
        } else if (ctrl.kind === 'field' && target) {
          if ((await target.locator.count()) === 0) {
            const refound = await findMarkedControl(page, within, depth, ctrl);
            if (!refound) {
              summary.pressedByPage[address] -= 1;
              continue;
            }
            target = refound;
          }
          typedValue = sampleValueFor(target.meta);
          await target.locator.click({ timeout: 5_000 });
          pendingWrites.length = 0;
          if (target.meta.contentEditable) {
            await page.keyboard.press('ControlOrMeta+A');
            await page.keyboard.type(typedValue);
          } else {
            await target.locator.fill(typedValue, { timeout: 5_000 });
          }
          await page.keyboard.press('Tab');
        } else if (ctrl.kind === 'combobox' && target && target.meta.tag === 'select') {
          if ((await target.locator.count()) === 0) {
            const refound = await findMarkedControl(page, within, depth, ctrl);
            if (!refound) {
              summary.pressedByPage[address] -= 1;
              continue;
            }
            target = refound;
          }
          const nextVal = await target.locator.evaluate((sel: HTMLSelectElement) => {
            const opt = [...sel.options].find(o => !o.disabled && o.value !== sel.value);
            return opt?.value;
          });
          if (nextVal !== undefined) {
            typedValue = nextVal;
            await target.locator.selectOption(nextVal);
          } else {
            await clickToggleOrControl(page, target.locator, target.meta);
          }
        } else if (target) {
          const clickLoc = page.locator(`[data-walk-click-id="${target.meta.selectorId}"]`);
          if ((await clickLoc.count()) === 0) {
            const refound = await findMarkedControl(page, within, depth, ctrl);
            if (!refound) {
              summary.pressedByPage[address] -= 1;
              continue;
            }
            target = refound;
          }
          await clickToggleOrControl(page, target.locator, target.meta);
        }

        let effectSeen = false;
        let lastInspected: PageInspection | undefined;
        await expect
          .poll(
            async () => {
              const now = await inspectPage(page);
              lastInspected = now;
              effectSeen =
                now.url !== before.url ||
                now.layerSig !== before.layerSig ||
                now.domSig !== before.domSig ||
                requestsOut.length > 0 ||
                downloads > 0 ||
                fileChoosers > 0 ||
                popups > 0 ||
                (ctrl.kind === 'press' && now.activeInField);
              if (!effectSeen) {
                const clip = await page
                  .evaluate(() => navigator.clipboard?.readText().catch(() => '') ?? '')
                  .catch(() => '');
                if (clip.trim().length > 0) {
                  clipboardDirty = true;
                  effectSeen = true;
                }
              }
              return effectSeen;
            },
            { timeout: 5_000, intervals: [25, 50, 100, 250, 500] },
          )
          .toBe(true)
          .catch(() => undefined);

        if (!effectSeen) {
          recordFault(where, ctrl, 'did nothing within 5 seconds');
        }

        if (pendingWrites.length > 0) {
          await Promise.all(pendingWrites);
          if (pendingWrites.length > 0) await Promise.all(pendingWrites);
          lastInspected = await inspectPage(page);
        }

        let waitingCleared = !lastInspected?.hasWaitingSign;
        if (!waitingCleared) {
          waitingCleared = true;
          await expect
            .poll(
              async () => {
                lastInspected = await inspectPage(page);
                return !lastInspected.hasWaitingSign;
              },
              {
                timeout: 20_000,
                intervals: [50, 100, 250, 500],
              },
            )
            .toBe(true)
            .catch(() => {
              waitingCleared = false;
            });
        }
        if (!waitingCleared) {
          recordFault(where, ctrl, 'waiting sign still visible after 20 seconds');
        }

        if (ctrl.kind === 'press' && before.layerSig.includes('menu:') && lastInspected && lastInspected.layerCount < before.layerCount) {
          await expect
            .poll(async () => (lastInspected = await inspectPage(page)).layerCount, { timeout: 400, intervals: [50, 100, 100, 150] })
            .toBe(before.layerCount)
            .catch(() => undefined);
        }

        const isClosingControl = /^(Close|Cancel|Back|Done|Dismiss)\b/i.test(ctrl.name);
        if (
          isClosingControl ||
          !lastInspected ||
          lastInspected.hasTransitioningModal ||
          lastInspected.hasOrphanedAriaHidden
        ) {
          await settlePage(page, false);
          lastInspected = await inspectPage(page);
        }
        const after = lastInspected;

        if (pageErrors.length > 0) {
          recordFault(where, ctrl, `pageerror: ${pageErrors[0]}`);
        }
        if (consoleErrors.length > 0) {
          recordFault(where, ctrl, `console.error: ${consoleErrors[0]}`);
        }
        if (badResponses.length > 0) {
          let guidance = after.visibleGuidance;
          if (!guidance) {
            await expect
              .poll(async () => (await inspectPage(page)).visibleGuidance, { timeout: 2_500 })
              .not.toBe('')
              .catch(() => undefined);
            guidance = (await inspectPage(page)).visibleGuidance;
          }
          if (!guidance) {
            const bad = badResponses[0];
            recordFault(where, ctrl, `HTTP ${bad.status} on ${bad.method} ${new URL(bad.url).pathname} without words saying what to do`);
          }
        }
        if (after.hasFatalScreen) {
          recordFault(where, ctrl, 'page crashed into a client-side application error screen');
        } else if (after.isEmpty) {
          recordFault(where, ctrl, 'left an empty page');
        } else if (!after.hasWayOn) {
          await expect
            .poll(async () => (await inspectPage(page)).hasWayOn, { timeout: 1_500 })
            .toBe(true)
            .catch(() => {
              recordFault(where, ctrl, 'left a page from which there is no way on');
            });
        }

        openedDeeperLayer =
          ctrl.kind === 'press' &&
          !isClosingControl &&
          after.pathname === before.pathname &&
          (after.layerCount > before.layerCount ||
            after.dataPageCount > before.dataPageCount ||
            (before.layerCount > 0 &&
              after.layerCount === before.layerCount &&
              pendingWrites.length === 0 &&
              after.layerSig !== before.layerSig &&
              after.layerSig.includes('dialog:')));

        opens = after.layerSig;

        // Requirement 5a: switch at top level keeps its new value after reload
        if (depth === 0 && ctrl.kind === 'switch' && originalChecked !== undefined && pendingWrites.length > 0 && target && !(await waitsForItsForm(target.locator))) {
          await Promise.all(pendingWrites);
          await settlePage(page);
          const expectedChecked = !originalChecked;
          await page.reload({ waitUntil: 'domcontentloaded' });
          await settlePage(page, true);
          if (!options.skipUnfold) await unfoldIn(page, unfoldSel);
          const reloaded = await findControlWhenReady(
            page,
            within,
            0,
            ctrl,
            !options.skipUnfold ? unfoldSel : undefined,
          );
          if (reloaded && reloaded.meta.checked !== expectedChecked) {
            recordFault(where, ctrl, `switch did not keep ${expectedChecked} after reload`);
          }
          if (reloaded && /Feature HTTP fixture|Feature SSE fixture|Switched on/i.test(ctrl.name)) {
            await clickToggleOrControl(page, reloaded.locator, reloaded.meta).catch(() => undefined);
            await settlePage(page, false);
          }
        }

        // Requirement 5b: combobox at top level keeps chosen option after reload
        if (depth === 0 && ctrl.kind === 'combobox' && target && target.meta.tag !== 'select') {
          const option = page.locator('[role="listbox"]:visible [role="option"]:not([aria-selected="true"]):not([aria-disabled="true"])').first();
          if (await option.isVisible().catch(() => false)) {
            const chosenText = ((await option.innerText().catch(() => '')) || '').split('\n')[0].trim();
            const writesBeforePick = pendingWrites.length;
            await option.click({ timeout: 3_000 }).catch(() => undefined);
            await Promise.all(pendingWrites.slice(writesBeforePick));
            await settlePage(page);
            const isKept = !(await waitsForItsForm(target.locator));
            if (chosenText && isKept && (pendingWrites.length > writesBeforePick || page.url() !== before.url)) {
              await page.reload({ waitUntil: 'domcontentloaded' });
              await settlePage(page, true);
              if (!options.skipUnfold) await unfoldIn(page, unfoldSel);
              const reloaded = await findControlWhenReady(
                page,
                within,
                0,
                ctrl,
                !options.skipUnfold ? unfoldSel : undefined,
              );
              if (reloaded && reloaded.meta.value && !reloaded.meta.value.includes(chosenText)) {
                recordFault(where, ctrl, `choice "${chosenText}" lost after reload (got "${reloaded.meta.value}")`);
              }
              await page.evaluate(() => {
                if (localStorage.getItem('flujo.locale') && localStorage.getItem('flujo.locale') !== 'en') {
                  localStorage.setItem('flujo.locale', 'en');
                }
              }).catch(() => undefined);
            }
          }
        }

        // Requirement 5c: auto-saved field at top level keeps its new value after reload
        const isEphemeralInput =
          ctrl.role === 'searchbox' ||
          ctrl.inputType === 'search' ||
          /^(Search\b|Find\b|Message$)/i.test(ctrl.name);
        if (depth === 0 && ctrl.kind === 'field' && typedValue !== undefined && pendingWrites.length > 0 && !isEphemeralInput && target && !(await waitsForItsForm(target.locator))) {
          await Promise.all(pendingWrites);
          await settlePage(page);
          const badWrite = badResponses.length > 0;
          if (!badWrite) {
            await page.reload({ waitUntil: 'domcontentloaded' });
            await settlePage(page, true);
            if (!options.skipUnfold) await unfoldIn(page, unfoldSel);
            const reloaded = await findControlWhenReady(
              page,
              within,
              0,
              ctrl,
              !options.skipUnfold ? unfoldSel : undefined,
            );
            if (reloaded && reloaded.meta.value !== undefined && reloaded.meta.value !== typedValue) {
              recordFault(where, ctrl, `field value "${typedValue}" lost after reload (got "${reloaded.meta.value}")`);
            }
            const trimmedOriginal = originalValue.trim();
            const isSystemPathOrCmd =
              /^mcp-servers\//i.test(trimmedOriginal) ||
              /^[\/\\]|^[A-Za-z]:[\/\\]/.test(trimmedOriginal) ||
              /^(Folder|Arguments|Command|Folders this app may work in)$/i.test(ctrl.name);
            if (
              reloaded &&
              (PROTECTED_FIXTURE_VALUES.has(trimmedOriginal) ||
                /^https?:\/\/127\.0\.0\.1:/i.test(trimmedOriginal) ||
                isSystemPathOrCmd)
            ) {
              const writesBeforeRestore = pendingWrites.length;
              await reloaded.locator.fill(originalValue, { timeout: 3_000 }).catch(() => undefined);
              await page.keyboard.press('Tab').catch(() => undefined);
              await Promise.all(pendingWrites.slice(writesBeforeRestore));
              await settlePage(page, false);
            }
          }
        }

        // Requirement 5d: what was deleted (or archived out of the active view) comes back with "Undo"
        const hasAskedToDelete = () => requestsOut.some(
          r => r.method === 'DELETE' || /\/delete(\?|$)/i.test(r.url),
        );
        if (target?.meta.isDelete && !openedDeeperLayer) {
          await expect.poll(hasAskedToDelete, { timeout: 5_000 }).toBe(true).catch(() => undefined);
        }
        const deleteRequestWentOut = hasAskedToDelete();
        const archiveAction = /^Archive\b/i.test(ctrl.name) && pendingWrites.length > 0;
        if (target?.meta.isDelete && deleteRequestWentOut && !openedDeeperLayer) {
          const undoBtn = page.getByRole('button', { name: /^(Undo\b|Bring it back$)/i }).first();
          const hasUndo = await undoBtn
            .waitFor({ state: 'visible', timeout: 5_000 })
            .then(() => true, () => false);
          if (!hasUndo) {
            recordFault(where, ctrl, 'deleted an item without offering "Undo"');
          } else {
            const writesBeforeUndo = pendingWrites.length;
            await undoBtn.click({ timeout: 5_000 });
            await Promise.all(pendingWrites.slice(writesBeforeUndo));
            await settlePage(page);
          }
        } else if (!openedDeeperLayer && (deleteRequestWentOut || archiveAction)) {
          const undoBtn = page.getByRole('button', { name: /^(Undo\b|Bring it back$)/i }).first();
          const hasUndo = archiveAction
            ? await undoBtn.waitFor({ state: 'visible', timeout: 3_000 }).then(() => true, () => false)
            : await undoBtn.isVisible().catch(() => false);
          if (hasUndo) {
            const writesBeforeUndo = pendingWrites.length;
            await undoBtn.click({ timeout: 3_000 }).catch(() => undefined);
            await Promise.all(pendingWrites.slice(writesBeforeUndo));
            await settlePage(page, false);
          }
        }

        const dismissTourLoc = page
          .locator('button[aria-label="Close tour"], button[aria-label="Continue tutorial later"]')
          .first();
        const launchesTour =
          /tutorial|tour/i.test(ctrl.name) ||
          (address === '/docs' && /^(Start|Continue|Do it again|Restart from beginning)$/i.test(ctrl.name));
        if (launchesTour) {
          openedDeeperLayer = false;
          await dismissTourLoc.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => undefined);
        }
        const tourOpen = await dismissTourLoc.isVisible().catch(() => false);
        if (tourOpen) {
          openedDeeperLayer = false;
          const writesBeforePause = pendingWrites.length;
          await dismissTourLoc.click({ timeout: 2_000 }).catch(() => undefined);
          await expect(dismissTourLoc).toBeHidden({ timeout: 5_000 }).catch(() => undefined);
          await Promise.all(pendingWrites.slice(writesBeforePause));
          if (pendingWrites.length > writesBeforePause) {
            await Promise.all(pendingWrites.slice(writesBeforePause));
          }
          await settlePage(page, false);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message.split('\n').slice(0, 14).join(' ') : String(err);
        recordFault(where, ctrl, `could not be pressed or completed: ${msg.slice(0, 900)}`);
      } finally {
        page.off('pageerror', onPageError);
        page.off('console', onConsole);
        page.off('request', onRequest);
        page.off('response', onResponse);
        page.off('download', onDownload);
        page.off('filechooser', onFileChooser);
        context.off('page', onPopup);
      }

      if (openedDeeperLayer && depth + 1 < 3) {
        await walkWay([...way, { kind: ctrl.kind, name: ctrl.name, occurrence: ctrl.occurrence, opens }]);
      }
    }
  };

  await walkWay([]);
}
