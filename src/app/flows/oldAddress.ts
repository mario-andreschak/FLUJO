import { redirect } from 'next/navigation';

export interface OldAddressProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Leads an address from before to its place on the page Agents, with everything after its "?". */
export async function toAgents({ searchParams }: OldAddressProps, place: Record<string, string>): Promise<never> {
  const query = new URLSearchParams(place);
  for (const [name, value] of Object.entries(await searchParams)) {
    if (!(name in place)) [value ?? []].flat().forEach(item => query.append(name, item));
  }
  redirect(`/flows?${query}`);
}
