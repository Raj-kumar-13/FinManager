import type { InvestApp } from "./api";

/** Portfolio app row plus fields not (yet) in api.ts. */
export type InvestAppX = InvestApp & {
  /** Uninvested cash in the account's own currency (null for T-bill / deposit accounts). */
  cashNative?: number | null;
};
