import { redirect } from 'next/navigation';

export interface OldAddressProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Leads an address from before to the page Automations, with everything after its "?". */
export async function toAutomations({ searchParams }: OldAddressProps, view?: 'day'): Promise<never> {
  const query = new URLSearchParams(view && { view });
  for (const [name, value] of Object.entries(await searchParams)) {
    query.delete(name);
    [value ?? []].flat().forEach(item => query.append(name, item));
  }
  redirect(`/automation/triggers${query.size ? `?${query}` : ''}`);
}
