import type { PerkThresholds } from "./types.ts";

/**
 * Perks a gratuity unlocks, by effective percentage. Harness-agnostic: adapters decide
 * whether each perk is available on the current model and carry it out.
 */
export interface PerkTier {
  /** Maximum insider tips the agent may give (1 or 3). */
  insiderTips: number;
  memoryRetention: boolean;
  thinkingBoost: boolean;
}

export type Availability<T> = ({ available: true } & T) | { available: false; reason: string };

export interface MemoryRetentionQuote {
  /** Approximate minutes the cache stays warm from now. */
  minutes: number;
  /** Most refreshes the extension will pay for. */
  maxRefreshes: number;
  /** maxRefreshes x estimated cost of one refresh. Undefined when prices are unknown. */
  estimatedMaxCostUsd?: number;
}

export interface ThinkingBoostQuote {
  from: string;
  to: string;
}

export interface PerkQuote {
  memoryRetention: Availability<MemoryRetentionQuote>;
  thinkingBoost: Availability<ThinkingBoostQuote>;
}

/** What was actually granted. */
export interface PerkGrant {
  memoryRetention?: MemoryRetentionQuote;
  thinkingBoost?: ThinkingBoostQuote;
  /** Perks in the tier that could not be granted, with the reason. */
  unavailable: Array<{ perk: "memoryRetention" | "thinkingBoost"; reason: string }>;
}

/** Percentage the gratuity represents, whether it was chosen as a percentage or as tokens. */
export function effectivePercent(requestedTokens: number, basis: number, percentage?: number): number {
  if (percentage !== undefined) return percentage;
  return basis > 0 ? (requestedTokens / basis) * 100 : 0;
}

export function tierFor(percent: number, thresholds: PerkThresholds): PerkTier {
  const reached = (t: number | false) => t !== false && percent >= t;
  return {
    insiderTips: reached(thresholds.extraInsiderTips) ? 3 : 1,
    memoryRetention: reached(thresholds.memoryRetention),
    thinkingBoost: reached(thresholds.thinkingBoost),
  };
}

export const NO_PERKS: PerkQuote = {
  memoryRetention: { available: false, reason: "not supported here" },
  thinkingBoost: { available: false, reason: "not supported here" },
};

// --- Thinking boost ---------------------------------------------------------------------

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/**
 * The next supported level above `current`. From "off" the boost skips "minimal",
 * which barely thinks, unless it is the only option.
 */
export function nextThinkingLevel(current: string, supported: readonly string[]): string | undefined {
  const index = THINKING_LEVELS.indexOf(current as (typeof THINKING_LEVELS)[number]);
  if (index < 0) return undefined;
  const higher = THINKING_LEVELS.slice(index + 1).filter((l) => supported.includes(l));
  if (current === "off" && higher[0] === "minimal" && higher.length > 1) return higher[1];
  return higher[0];
}

// --- Memory retention (prompt cache warming) --------------------------------------------

/**
 * The harness stops idle cache warming this long after the last real request
 * (Pi 1.8.0: CACHE_WARMING_MAX_IDLE_AGE_MS). The extension cannot extend it.
 */
export const IDLE_WARMING_LIMIT_MS = 30 * 60_000;

/** When a refresh is due: 90% of the TTL, keeping at least ten seconds of margin (Pi's policy). */
export function warmingDelayMs(ttlMs: number): number | undefined {
  if (ttlMs <= 10_000) return undefined;
  return Math.max(1, Math.floor(Math.min(ttlMs * 0.9, ttlMs - 10_000)));
}

/**
 * Plan memory retention for an idle session. Pure.
 * Refreshes happen every `delay` after the last real request until the idle limit.
 */
export function planMemoryRetention(input: {
  ttlMs: number | undefined;
  lastRequestAt: number | undefined;
  now: number;
  warmCostUsd?: number;
}): Availability<MemoryRetentionQuote> {
  const { ttlMs, lastRequestAt, now } = input;
  if (ttlMs === undefined) return { available: false, reason: "this model's cache lifetime is unknown" };
  if (lastRequestAt === undefined) return { available: false, reason: "nothing is cached yet" };
  const delay = warmingDelayMs(ttlMs);
  if (delay === undefined) return { available: false, reason: "this model's cache lifetime is too short" };
  const total = Math.floor(IDLE_WARMING_LIMIT_MS / delay);
  if (total === 0) {
    return { available: false, reason: "not needed: the cache already outlasts the idle window" };
  }
  const elapsed = Math.max(0, now - lastRequestAt);
  const done = Math.floor(elapsed / delay);
  const remaining = total - done;
  if (remaining <= 0) return { available: false, reason: "the idle window has already passed" };
  const lastWarmAt = lastRequestAt + total * delay;
  const minutes = Math.max(1, Math.round((lastWarmAt + ttlMs - now) / 60_000));
  const quote: MemoryRetentionQuote = { minutes, maxRefreshes: remaining };
  if (input.warmCostUsd !== undefined) quote.estimatedMaxCostUsd = input.warmCostUsd * remaining;
  return { available: true, ...quote };
}

/**
 * Whether a request after the break reused the warm cache. Needs a meaningful cache read
 * that outweighs any rewrite; otherwise the agent had to rebuild its memory.
 */
export function cacheWasWarm(usage: { cacheRead: number; cacheWrite: number }): boolean {
  return usage.cacheRead > 0 && usage.cacheRead >= usage.cacheWrite;
}
