import { redirect } from 'next/navigation';

type Asked = Record<string, string | string[] | undefined>;

export interface OldAddressProps {
  searchParams: Promise<Asked>;
}

/** Leads to `path` with everything that stood after the "?"; `usual` counts where the address does not say it. */
export function leadTo(path: string, asked: Asked, usual?: Record<string, string>): never {
  const query = new URLSearchParams(usual);
  for (const [name, value] of Object.entries(asked)) {
    query.delete(name);
    [value ?? []].flat().forEach(item => query.append(name, item));
  }
  redirect(`${path}${query.size ? `?${query}` : ''}`);
}

/** Leads an address from before to the page Automations. */
export async function toAutomations({ searchParams }: OldAddressProps, view?: 'day'): Promise<never> {
  leadTo('/automation/triggers', await searchParams, view && { view });
}

/** Leads an address from before to its place on the page Agents. */
export async function toAgents({ searchParams }: OldAddressProps, place: Record<string, string>): Promise<never> {
  leadTo('/flows', { ...place, ...await searchParams, ...place });
}
