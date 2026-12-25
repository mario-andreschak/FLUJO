import { usePageAddress } from '@/frontend/hooks/usePageAddress';

export const AUTOMATION_VIEWS = ['list', 'day', 'map'] as const;
export type AutomationView = typeof AUTOMATION_VIEWS[number];

const isView = (value: string | null): value is AutomationView => AUTOMATION_VIEWS.some(view => view === value);

/** What is open stands in the address: `?view=day&day=2026-12-24`, `?automation=<id>`, `?edit=<id>` or `?add=1` (with `&from=<id>` for a copy). Back closes it. */
export function useAutomationAddress() {
  const { params, hrefOf, goTo, open, exchange, close, replace } = usePageAddress('/automation/triggers');
  const openId = params.get('automation') ?? undefined;
  const asked = params.get('view');
  const view = isView(asked) ? asked : 'list';
  return {
    view,
    openId,
    /** The day to look at. Missing for today. */
    day: params.get('day') ?? undefined,
    showDay: (day: string | null) => replace({ day }),
    editId: params.get('edit') ?? undefined,
    isAdding: params.has('add'),
    copyOf: params.get('from') ?? undefined,
    hrefOfAutomation: (id: string) => hrefOf({ automation: id, view: null, edit: null, add: null, from: null }),
    showView: (next: AutomationView) => goTo({ view: next === 'list' ? null : next, day: null }),
    /** From one automation of the list to the next is no step of its own, so Back leads to the list. */
    open: (id: string) => {
      const changes = { automation: id, view: null, day: null };
      if (openId && view === 'list') exchange(changes);
      else open(changes);
    },
    showOnMap: (id: string | null) => goTo({ automation: id, view: 'map' }),
    closeDetails: () => close({ automation: null }),
    /** For an automation that is gone: no step may lead to it. */
    leaveDetails: () => replace({ automation: null }),
    add: (from?: string) => open({ add: '1', from: from ?? null, edit: null }),
    edit: (id: string) => open({ edit: id }),
    closeForm: () => close({ edit: null, add: null, from: null }),
    /** Shows the new automation instead of the form it was made with. */
    openMade: (id: string) => replace({ automation: id, edit: null, add: null, from: null, view: null }),
  };
}
