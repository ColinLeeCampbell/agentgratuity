import { describe, expect, it } from "vitest";
import {
  IDLE_WARMING_LIMIT_MS,
  cacheWasWarm,
  effectivePercent,
  nextThinkingLevel,
  planMemoryRetention,
  tierFor,
  warmingDelayMs,
} from "../../src/core/perks.ts";
import {
  DECLINED,
  DECLINED_STREAK,
  TIPPED_STREAK,
  declineReaction,
  pick,
  tipReaction,
} from "../../src/reactions/lines.ts";
import { DEFAULT_CONFIG } from "../../src/storage/config.ts";

const FIVE_MIN = 5 * 60_000;

describe("tiers", () => {
  it("unlocks perks at the configured percentages", () => {
    expect(tierFor(18, DEFAULT_CONFIG.perks)).toEqual({
      insiderTips: 1,
      memoryRetention: false,
      thinkingBoost: false,
    });
    expect(tierFor(20, DEFAULT_CONFIG.perks)).toEqual({
      insiderTips: 1,
      memoryRetention: true,
      thinkingBoost: false,
    });
    expect(tierFor(25, DEFAULT_CONFIG.perks)).toEqual({
      insiderTips: 3,
      memoryRetention: true,
      thinkingBoost: true,
    });
  });
  it("respects disabled perks", () => {
    const tier = tierFor(100, { memoryRetention: false, thinkingBoost: false, extraInsiderTips: false });
    expect(tier).toEqual({ insiderTips: 1, memoryRetention: false, thinkingBoost: false });
  });
  it("computes the effective percentage of token amounts", () => {
    expect(effectivePercent(7500, 30000)).toBe(25);
    expect(effectivePercent(100, 0)).toBe(0);
    expect(effectivePercent(1, 30000, 18)).toBe(18);
  });
});

describe("thinking boost", () => {
  const all = ["off", "minimal", "low", "medium", "high", "xhigh"];
  it("moves one supported level up", () => {
    expect(nextThinkingLevel("low", all)).toBe("medium");
    expect(nextThinkingLevel("medium", ["off", "minimal", "low", "medium", "high"])).toBe("high");
    expect(nextThinkingLevel("high", ["off", "low", "medium", "high", "max"])).toBe("max");
  });
  it("skips minimal when starting from off", () => {
    expect(nextThinkingLevel("off", all)).toBe("low");
    expect(nextThinkingLevel("off", ["off", "minimal"])).toBe("minimal");
  });
  it("has nowhere to go at the top or for unknown levels", () => {
    expect(nextThinkingLevel("xhigh", all)).toBeUndefined();
    expect(nextThinkingLevel("off", ["off"])).toBeUndefined();
    expect(nextThinkingLevel("turbo", all)).toBeUndefined();
  });
});

describe("memory retention", () => {
  it("uses Pi's refresh timing", () => {
    expect(warmingDelayMs(FIVE_MIN)).toBe(270_000);
    expect(warmingDelayMs(10_000)).toBeUndefined();
  });

  it("plans refreshes until the idle limit and estimates the cost", () => {
    const plan = planMemoryRetention({ ttlMs: FIVE_MIN, lastRequestAt: 0, now: 30_000, warmCostUsd: 0.03 });
    expect(plan).toEqual({
      available: true,
      minutes: 32,
      maxRefreshes: 6,
      estimatedMaxCostUsd: expect.closeTo(0.18),
    });
  });

  it("counts refreshes that already happened", () => {
    const plan = planMemoryRetention({ ttlMs: FIVE_MIN, lastRequestAt: 0, now: 600_000 });
    expect(plan).toMatchObject({ available: true, maxRefreshes: 4 });
    expect(plan.available && plan.estimatedMaxCostUsd).toBe(undefined);
  });

  it("explains every reason it is unavailable", () => {
    const reason = (input: Parameters<typeof planMemoryRetention>[0]) => {
      const plan = planMemoryRetention(input);
      return plan.available ? "available" : plan.reason;
    };
    expect(reason({ ttlMs: undefined, lastRequestAt: 0, now: 0 })).toMatch(/lifetime is unknown/);
    expect(reason({ ttlMs: FIVE_MIN, lastRequestAt: undefined, now: 0 })).toMatch(/nothing is cached/);
    expect(reason({ ttlMs: 60 * 60_000, lastRequestAt: 0, now: 0 })).toMatch(/not needed/);
    expect(reason({ ttlMs: FIVE_MIN, lastRequestAt: 0, now: IDLE_WARMING_LIMIT_MS })).toMatch(
      /already passed/,
    );
  });

  it("detects whether the cache was still warm", () => {
    expect(cacheWasWarm({ cacheRead: 50_000, cacheWrite: 300 })).toBe(true);
    expect(cacheWasWarm({ cacheRead: 0, cacheWrite: 50_000 })).toBe(false);
    expect(cacheWasWarm({ cacheRead: 2_000, cacheWrite: 50_000 })).toBe(false);
  });
});

describe("reactions", () => {
  it("picks lines deterministically from the random source", () => {
    expect(pick(["a", "b", "c"], () => 0)).toBe("a");
    expect(pick(["a", "b", "c"], () => 0.99)).toBe("c");
    expect(pick(["a"], () => 1)).toBe("a");
  });
  it("marks every third consecutive decline or tip", () => {
    expect(DECLINED).toContain(declineReaction(1, () => 0));
    expect(DECLINED_STREAK).toContain(declineReaction(3, () => 0));
    expect(TIPPED_STREAK).toContain(tipReaction({ topTier: false, absurd: false, streak: 3 }, () => 0));
  });
  it("never threatens worse service", () => {
    for (const line of [...DECLINED, ...DECLINED_STREAK]) expect(line).not.toMatch(/slower|worse|punish/i);
  });
});
