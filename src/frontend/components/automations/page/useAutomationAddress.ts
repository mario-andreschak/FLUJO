import { usePageAddress } from '@/frontend/hooks/usePageAddress';

export const AUTOMATION_VIEWS = ['list', 'day', 'map', 'teams'] as const;
export type AutomationView = typeof AUTOMATION_VIEWS[number];

const isView = (value: string | null): value is AutomationView => AUTOMATION_VIEWS.some(view => view === value);

const goTo = (address: string) => window.history.pushState(null, '', address);

/** What is open stands in the address: `?view=day&day=2026-12-24`, `?automation=<id>`, `?edit=<id>` or `?add=1` (with `&from=<id>` for a copy). Back closes it. */
export function useAutomationAddress() {
  const { params, hrefOf, replace, open, close } = usePageAddress('/automation/triggers');
  const openId = params.get('automation') ?? undefined;
  const asked = params.get('view');
  const view = isView(asked) ? asked : 'list';
  return {
    view,
    openId,
    /** The day to look at. Missing for today. */
    day: params.get('day') ?? undefined,
    showDay: (day: string | null) => replace(hrefOf({ day }), false),
    editId: params.get('edit') ?? undefined,
    isAdding: params.has('add'),
    copyOf: params.get('from') ?? undefined,
    hrefOfAutomation: (id: string) => hrefOf({ automation: id, view: null, edit: null, add: null, from: null }),
    showView: (next: AutomationView) => goTo(hrefOf({ view: next === 'list' ? null : next, day: null })),
    /** From one automation of the list to the next is no step of its own, so Back leads to the list. */
    open: (id: string) => {
      const address = hrefOf({ automation: id, view: null, day: null });
      if (openId && view === 'list') replace(address);
      else open(address);
    },
    showOnMap: (id: string | null) => goTo(hrefOf({ automation: id, view: 'map' })),
    closeDetails: () => close({ automation: null }),
    /** For an automation that is gone: no step may lead to it. */
    leaveDetails: () => replace(hrefOf({ automation: null }), false),
    add: (from?: string) => open(hrefOf({ add: '1', from: from ?? null, edit: null })),
    edit: (id: string) => open(hrefOf({ edit: id })),
    closeForm: () => close({ edit: null, add: null, from: null }),
    /** Shows the new automation instead of the form it was made with. */
    openMade: (id: string) => replace(hrefOf({ automation: id, edit: null, add: null, from: null, view: null }), false),
  };
}
