/**
 * Global country modes. LossBook is not a single-country product: the user
 * picks where they pay tax and the agent follows that mode's rebuy timing.
 * This is a simplified model for decision-making, NOT tax advice — rules
 * change and personal circumstances matter; confirm with a tax professional.
 */
export type CountryCode = "NG" | "US" | "GB" | "CA" | "AU" | "OTHER";
export type RebuyMode = "instant" | "delayed-31d";

export interface CountryMode {
  code: CountryCode;
  label: string;
  mode: RebuyMode;
  /** Days to wait before rebuying the same asset (0 = straight back). */
  rebuyDelayDays: number;
  /** Short plain-English summary shown in UI + CSV notes. */
  note: string;
  csvNote: string;
}

export const COUNTRY_MODES: Record<CountryCode, CountryMode> = {
  NG: {
    code: "NG",
    label: "Nigeria",
    mode: "instant",
    rebuyDelayDays: 0,
    note: "Instant sell + buyback. FIFO lots; digital-asset losses are modelled as ring-fenced against digital-asset gains (Nigeria 2026 guidelines).",
    csvNote: "Nigeria mode: FIFO, loss ring-fenced to digital-asset gains; not tax advice",
  },
  US: {
    code: "US",
    label: "United States",
    mode: "instant",
    rebuyDelayDays: 0,
    note: "Instant sell + buyback of the same coin. Crypto wash-sale treatment can change — check current rules.",
    csvNote: "US mode: instant rebuy; wash-sale rules may change; not tax advice",
  },
  GB: {
    code: "GB",
    label: "United Kingdom",
    mode: "delayed-31d",
    rebuyDelayDays: 31,
    note: "31-day mode: sell into USDC now, agent schedules the buyback after 31 days so the loss is not matched away by a same-asset repurchase.",
    csvNote: "UK mode: 31-day delayed rebuy scheduled; not tax advice",
  },
  CA: {
    code: "CA",
    label: "Canada",
    mode: "delayed-31d",
    rebuyDelayDays: 31,
    note: "31-day mode: sell into USDC now, agent schedules the buyback after 31 days (superficial-loss window).",
    csvNote: "Canada mode: 31-day delayed rebuy scheduled; not tax advice",
  },
  AU: {
    code: "AU",
    label: "Australia",
    mode: "delayed-31d",
    rebuyDelayDays: 31,
    note: "31-day mode: sell into USDC now, agent schedules the buyback after 31 days.",
    csvNote: "Australia mode: 31-day delayed rebuy scheduled; not tax advice",
  },
  OTHER: {
    code: "OTHER",
    label: "Other / not sure",
    mode: "instant",
    rebuyDelayDays: 0,
    note: "Instant sell + buyback by default. Check your local wash-sale / cooldown rules before relying on a booked loss.",
    csvNote: "Other-country mode: instant rebuy, check local cooldown rules; not tax advice",
  },
};

export function countryMode(code: unknown): CountryMode {
  const key = String(code ?? "OTHER").toUpperCase() as CountryCode;
  return COUNTRY_MODES[key] ?? COUNTRY_MODES.OTHER;
}

export function scheduledRebuyAt(from: Date, mode: CountryMode): string | null {
  if (mode.rebuyDelayDays <= 0) return null;
  return new Date(from.getTime() + mode.rebuyDelayDays * 86_400_000).toISOString();
}
