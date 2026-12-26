/** How much a person wants to spend in a calendar month before FLUJO tells them. */
export interface MonthAmount {
  usd: number;
  /** The months are those of this time zone. */
  timeZone: string;
  /** Automations rest from then on until the next month begins. */
  pausesAutomations?: true;
}

export interface MonthSpending {
  /** "2026-12" */
  month: string;
  /** What the AI services said their answers cost. FLUJO never estimates a price. */
  usd: number;
  amount?: MonthAmount;
  /** The amount is spent, and nobody has seen the note about it yet. */
  isNews?: true;
  /** Only the owners of the workspace set the amount and are told. */
  isForYou: boolean;
}
