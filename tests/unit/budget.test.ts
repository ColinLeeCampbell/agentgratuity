import { describe, expect, it } from "vitest";
import {
  AuthorizedBudget,
  INPUT_SAFETY_RATIO,
  MIN_OUTPUT_TOKENS,
  estimateCostUsd,
  estimateTextTokens,
  inputAllowance,
  planReview,
} from "../../src/core/budget.ts";

const model = {
  contextWindow: 200_000,
  maxTokens: 8192,
  cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
};

describe("planReview", () => {
  it("honours a higher minimum output when reasoning shares the cap (#5)", () => {
    const base = { contextWindow: 200_000, maxTokens: 8192 };
    expect(planReview(1500, 600, base).ok).toBe(true);
    const reasoning = planReview(1500, 600, { ...base, minOutputTokens: 1024 });
    expect(reasoning).toMatchObject({ ok: false, reason: "budget-too-small" });
    expect(!reasoning.ok && reasoning.detail).toMatch(/fewer than 1024 output tokens/);
    expect(planReview(3000, 600, { ...base, minOutputTokens: 1024 }).ok).toBe(true);
  });

  it("caps output at budget minus estimated input", () => {
    const plan = planReview(6000, 2000, model);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.estimatedInputTokens).toBe(Math.ceil(2000 * INPUT_SAFETY_RATIO));
    expect(plan.outputCap).toBe(6000 - plan.estimatedInputTokens);
    expect(plan.estimatedInputTokens + plan.outputCap).toBeLessThanOrEqual(6000);
  });

  it("respects the model's output limit", () => {
    const plan = planReview(16000, 1000, { ...model, maxTokens: 4096 });
    expect(plan.ok && plan.outputCap).toBe(4096);
  });

  it("respects the context window", () => {
    const plan = planReview(16000, 6000, { ...model, contextWindow: 8192 });
    expect(plan.ok).toBe(true);
    if (plan.ok) expect(plan.estimatedInputTokens + plan.outputCap).toBeLessThanOrEqual(8192 - 1024);
    expect(planReview(16000, 7000, { ...model, contextWindow: 8192 })).toMatchObject({
      ok: false,
      reason: "context-window-too-small",
    });
  });

  it("refuses budgets that cannot fund a minimal response", () => {
    expect(planReview(500, 300, model)).toMatchObject({ ok: false, reason: "budget-too-small" });
    const edge = planReview(1000, 0, model);
    expect(edge.ok && edge.outputCap).toBeGreaterThanOrEqual(MIN_OUTPUT_TOKENS);
  });

  it("estimates an upper-bound cost when prices are known", () => {
    const plan = planReview(6000, 2000, model);
    expect(plan.ok && plan.estimatedMaxCostUsd).toBeCloseTo((2300 * 3 + 3700 * 15) / 1e6, 8);
  });
});

describe("inputAllowance", () => {
  it("leaves room for output and the safety margin", () => {
    const allowance = inputAllowance(6000, model);
    expect(allowance * INPUT_SAFETY_RATIO + MIN_OUTPUT_TOKENS).toBeLessThanOrEqual(6000);
    expect(planReview(6000, allowance, model).ok).toBe(true);
  });
  it("is never negative", () => {
    expect(inputAllowance(10, model)).toBe(0);
  });
});

describe("estimateCostUsd", () => {
  it("returns undefined when prices are unknown", () => {
    expect(estimateCostUsd(undefined, 100, 100)).toBeUndefined();
    expect(estimateCostUsd({ input: 0, output: 0 }, 100, 100)).toBeUndefined();
  });
  it("uses the most expensive tier", () => {
    const cost = { input: 1, output: 2, tiers: [{ input: 5, output: 10 }] };
    expect(estimateCostUsd(cost, 1_000_000, 1_000_000)).toBe(15);
  });
});

describe("estimateTextTokens", () => {
  it("is conservative (3 chars per token)", () => {
    expect(estimateTextTokens("abcdefghi")).toBe(3);
    expect(estimateTextTokens("abcdefghij")).toBe(4);
  });
});

describe("AuthorizedBudget", () => {
  it("allows exactly one request", () => {
    const b = new AuthorizedBudget(1000);
    expect(b.beginRequest()).toBe(true);
    expect(b.beginRequest()).toBe(false);
    expect(b.exhausted).toBe(true);
  });
  it("reports unused and over-budget tokens from actual usage", () => {
    const b = new AuthorizedBudget(1000);
    b.beginRequest();
    b.settle(900);
    expect([b.unusedTokens, b.overBudgetTokens]).toEqual([100, 0]);
    b.settle(1100);
    expect([b.unusedTokens, b.overBudgetTokens]).toEqual([0, 100]);
  });
  it("reports nothing when usage is unknown", () => {
    const b = new AuthorizedBudget(1000);
    b.settle(undefined);
    expect(b.unusedTokens).toBeUndefined();
  });
  it("rejects invalid amounts", () => {
    expect(() => new AuthorizedBudget(0)).toThrow();
    expect(() => new AuthorizedBudget(1.5)).toThrow();
  });
});
