import type { GratuityConfig, GratuitySelection } from "./types.ts";

export interface GratuityAmount {
  /** Final authorized token budget after min/max limits. */
  requestedTokens: number;
  /** Amount before min/max limits were applied. */
  unclampedTokens: number;
  /** The percentage the user chose, when they chose one. */
  percentage?: number;
  /** Which limit changed the amount, if any. */
  limitedBy?: "min" | "max";
}

/**
 * requestedTokens = floor(basis * percentage / 100), then clamped to
 * [minGratuityTokens, maxGratuityTokens]. A fixed token amount is clamped the same way.
 *
 * Returns undefined for "no tip" and for invalid selections. The result is a proposal
 * shown to the user; nothing here authorizes spending.
 */
export function calculateGratuity(
  basis: number,
  selection: GratuitySelection,
  limits: Pick<GratuityConfig, "minGratuityTokens" | "maxGratuityTokens">,
): GratuityAmount | undefined {
  if (selection.kind === "none") return undefined;
  if (!Number.isFinite(basis) || basis < 0) return undefined;

  let unclamped: number;
  let percentage: number | undefined;
  if (selection.kind === "percent") {
    if (!isValidPercent(selection.percent)) return undefined;
    percentage = selection.percent;
    unclamped = Math.floor(basis * (selection.percent / 100));
  } else {
    if (!Number.isInteger(selection.tokens) || selection.tokens <= 0) return undefined;
    unclamped = selection.tokens;
  }

  const { minGratuityTokens: min, maxGratuityTokens: max } = limits;
  let requestedTokens = unclamped;
  let limitedBy: GratuityAmount["limitedBy"];
  if (requestedTokens < min) {
    requestedTokens = min;
    limitedBy = "min";
  } else if (requestedTokens > max) {
    requestedTokens = max;
    limitedBy = "max";
  }

  const amount: GratuityAmount = { requestedTokens, unclampedTokens: unclamped };
  if (percentage !== undefined) amount.percentage = percentage;
  if (limitedBy) amount.limitedBy = limitedBy;
  return amount;
}

export function isValidPercent(value: number): boolean {
  return Number.isFinite(value) && value > 0 && value <= 100;
}

export type ParsedCustom = { ok: true; selection: GratuitySelection } | { ok: false; error: string };

/**
 * Parse a custom gratuity typed by the user.
 *
 *   "15%" / "15 %" / "12.5%"  -> 15 percent
 *   "4000" / "4000 tokens"    -> 4,000 tokens
 *   "4k" / "4.5k"             -> 4,000 / 4,500 tokens
 *   "15"                      -> 15 percent (bare numbers up to 100 are percentages)
 *   "0", "", "none"           -> no tip
 */
export function parseCustomGratuity(input: string): ParsedCustom {
  const text = input.trim().toLowerCase().replace(/,/g, "").replace(/_/g, "");
  if (text === "" || text === "0" || text === "none" || text === "no" || text === "0%") {
    return { ok: true, selection: { kind: "none" } };
  }

  let match = /^(\d+(?:\.\d+)?)\s*%$/.exec(text);
  if (match) {
    const percent = Number(match[1]);
    if (!isValidPercent(percent))
      return { ok: false, error: "Percentages must be greater than 0 and at most 100." };
    return { ok: true, selection: { kind: "percent", percent } };
  }

  match = /^(\d+(?:\.\d+)?)\s*k(?:\s*tokens?)?$/.exec(text);
  if (match) {
    const tokens = Math.floor(Number(match[1]) * 1000);
    if (tokens <= 0) return { ok: false, error: "Token amounts must be positive." };
    return { ok: true, selection: { kind: "tokens", tokens } };
  }

  match = /^(\d+)\s*(?:t|tok|tokens?)$/.exec(text);
  if (match) {
    const tokens = Number(match[1]);
    if (tokens <= 0) return { ok: false, error: "Token amounts must be positive." };
    return { ok: true, selection: { kind: "tokens", tokens } };
  }

  match = /^(\d+(?:\.\d+)?)$/.exec(text);
  if (match) {
    const value = Number(match[1]);
    if (value <= 100) return { ok: true, selection: { kind: "percent", percent: value } };
    if (!Number.isInteger(value)) return { ok: false, error: "Token amounts must be whole numbers." };
    return { ok: true, selection: { kind: "tokens", tokens: value } };
  }

  return { ok: false, error: 'Enter a percentage like "15%" or a token amount like "4000" or "4k".' };
}
