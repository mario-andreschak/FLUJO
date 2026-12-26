/** The order people expect in a list: capitals do not matter, and "calendar-5" comes before "calendar-26". */
export const compareNames = (one: string, other: string): number =>
  one.localeCompare(other, undefined, { sensitivity: 'base', numeric: true });
