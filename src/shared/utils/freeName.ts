/** Two who take part never have the same name: the second one gets a number. */
export function freeName(name: string, taken: ReadonlyArray<{ name: string }>): string {
  const used = new Set(taken.map((other) => other.name.trim().toLocaleLowerCase()));
  let free = name.trim();
  for (let number = 2; used.has(free.toLocaleLowerCase()); number += 1) free = `${name.trim()} (${number})`;
  return free;
}
