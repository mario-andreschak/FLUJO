/** A value apps share, the way a page sees it: a secret one is masked. */
export interface ShownValue {
  value: string;
  metadata: { isSecret: boolean };
  /** Tells whether it is still the one the page has. */
  revision?: string;
}
export type ShownValues = Record<string, ShownValue>;

/** The answer to a save when others changed the same values meanwhile; `null` for one that was removed. */
export interface ValuesChangedMeanwhile {
  code: 'VALUES_CHANGED_MEANWHILE';
  error: string;
  current: Record<string, ShownValue | null>;
}
