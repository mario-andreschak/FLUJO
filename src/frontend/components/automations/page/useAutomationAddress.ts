import { useRef } from 'react';
import { useSearchParams } from 'next/navigation';

export const AUTOMATION_VIEWS = ['list', 'day', 'map', 'teams'] as const;
export type AutomationView = typeof AUTOMATION_VIEWS[number];

const isView = (value: string | null): value is AutomationView => AUTOMATION_VIEWS.some(view => view === value);

/** What is open stands in the address: `?view=day&day=2026-12-24`, `?automation=<id>`, `?edit=<id>` or `?add=1` (with `&from=<id>` for a copy). Back closes it. */
export function useAutomationAddress() {
  const params = useSearchParams();
  /** How many steps back stay on this page. */
  const ourSteps = useRef(0);
  const hrefOf = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [name, value] of Object.entries(changes)) {
      if (value === null) next.delete(name);
      else next.set(name, value);
    }
    const query = next.toString();
    return `/automation/triggers${query ? `?${query}` : ''}`;
  };
  const push = (address: string) => {
    ourSteps.current += 1;
    window.history.pushState(null, '', address);
  };
  const close = (names: Record<string, null>) => {
    if (ourSteps.current) {
      ourSteps.current -= 1;
      window.history.back();
    } else window.history.replaceState(null, '', hrefOf(names));
  };
  const openId = params.get('automation') ?? undefined;
  const view = params.get('view');
  return {
    view: isView(view) ? view : 'list',
    openId,
    /** The day to look at. Missing for today. */
    day: params.get('day') ?? undefined,
    showDay: (day: string | null) => window.history.replaceState(null, '', hrefOf({ day })),
    editId: params.get('edit') ?? undefined,
    isAdding: params.has('add'),
    copyOf: params.get('from') ?? undefined,
    hrefOfAutomation: (id: string) => hrefOf({ automation: id, view: null, edit: null, add: null, from: null }),
    showView: (next: AutomationView) => window.history.pushState(null, '', hrefOf({ view: next === 'list' ? null : next, day: null })),
    open: (id: string) => {
      const address = hrefOf({ automation: id, view: null, day: null });
      if (openId) window.history.replaceState(null, '', address);
      else push(address);
    },
    showOnMap: (id: string | null) => window.history.pushState(null, '', hrefOf({ automation: id, view: 'map' })),
    closeDetails: () => close({ automation: null }),
    add: (from?: string) => push(hrefOf({ add: '1', from: from ?? null, edit: null })),
    edit: (id: string) => push(hrefOf({ edit: id })),
    closeForm: () => close({ edit: null, add: null, from: null }),
    /** Shows the new automation instead of the form it was made with. */
    openMade: (id: string) => window.history.replaceState(null, '', hrefOf({ automation: id, edit: null, add: null, from: null, view: null })),
  };
}
