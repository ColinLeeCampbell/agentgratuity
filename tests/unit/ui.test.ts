import { confirmationText, perkConfirmationText } from "../../src/adapters/pi/ui.ts";
import { NO_PERKS } from "../../src/core/perks.ts";
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import type { TipChoice } from "../../src/controller.ts";
import type { GratuityReceipt } from "../../src/core/types.ts";
import { renderReceipt } from "../../src/ui/receipt.ts";
import { HELP_LINES, renderHistory, renderStats } from "../../src/ui/statistics.ts";
import { plainStyle } from "../../src/ui/style.ts";
import { TipSelector, renderTipScreen } from "../../src/ui/tip-selector.ts";
import { makeOffer } from "../fixtures/offer.ts";

const KEYS = { left: "\x1b[D", right: "\x1b[C", enter: "\r", escape: "\x1b", tab: "\t" };

describe("renderTipScreen", () => {
  it.each([12, 20, 30, 44, 62, 80, 200])("fits width %i", (width) => {
    const lines = renderTipScreen(makeOffer(), 1, width, plainStyle);
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
  });

  it.each([12, 30, 62])("fits width %i with a subtitle and a large-party notice", (width) => {
    const offer = makeOffer({
      subtitle: "Your agent has turned the terminal around to face you.",
      largeParty: "Suggested gratuity for large parties (34 tool calls). Still optional.",
    });
    const lines = renderTipScreen(offer, 1, width, plainStyle);
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
    if (width === 62) {
      const text = lines.join("\n");
      expect(text).toContain("turned the terminal around");
      expect(text).toContain("(34 tool calls)");
    }
  });

  it("shows usage, options, cost, and the no-tip option", () => {
    const text = renderTipScreen(makeOffer(), 1, 80, plainStyle).join("\n");
    for (const s of [
      "AgentGratuity",
      "24,800",
      "5,200",
      "30,000",
      "18%",
      "5,400",
      "6,000",
      "7,500",
      "[ Custom ]",
      "[ No tip ]",
      "100% of gratuities fund additional",
      "$0.05",
      "Esc no tip",
    ]) {
      expect(text).toContain(s);
    }
  });

  it("lists the perks the focused amount includes, marking unavailable ones", () => {
    const offer = makeOffer({
      perks: {
        memoryRetention: { available: true, minutes: 32, maxRefreshes: 6 },
        thinkingBoost: { available: false, reason: "this model does not think" },
      },
    });
    const at = (focus: number) => renderTipScreen(offer, focus, 80, plainStyle).join(" ");
    expect(at(0)).toContain("Includes: 1 insider tip");
    expect(at(0)).not.toContain("memory retention");
    expect(at(1)).toContain("1 insider tip · memory retention");
    expect(at(2)).toContain("up to 3 insider tips · memory retention ·");
    expect(at(2)).toContain("thinking (n/a)");
  });

  it("uses a stacked layout on narrow terminals", () => {
    const text = renderTipScreen(makeOffer(), 0, 34, plainStyle).join("\n");
    expect(text).toContain("› 18%");
    expect(text).not.toContain("┏");
  });

  it("warns when cost is unknown", () => {
    const offer = makeOffer({ costUnknown: true });
    for (const o of offer.options) delete o.estimatedMaxCostUsd;
    expect(renderTipScreen(offer, 0, 80, plainStyle).join(" ")).toMatch(/Cost could not be determined/);
  });
});

describe("TipSelector", () => {
  const run = (keys: string[], offer = makeOffer()) => {
    const results: TipChoice[] = [];
    const selector = new TipSelector(offer, plainStyle, (c) => results.push(c));
    for (const k of keys) selector.handleInput(k);
    return { results, selector };
  };

  it("starts on the default percentage", () => {
    expect(run([]).selector.focusIndex).toBe(1);
  });
  it("Escape and n choose no tip", () => {
    expect(run([KEYS.escape]).results).toEqual([{ kind: "none" }]);
    expect(run(["n"]).results).toEqual([{ kind: "none" }]);
  });
  it("arrows move and Enter selects", () => {
    expect(run([KEYS.right, KEYS.enter]).results).toEqual([{ kind: "preset", index: 2 }]);
    expect(run([KEYS.left, KEYS.enter]).results).toEqual([{ kind: "preset", index: 0 }]);
    expect(run([KEYS.left, KEYS.left, KEYS.enter]).results).toEqual([{ kind: "none" }]); // wraps to No tip
    expect(run([KEYS.right, KEYS.right, KEYS.enter]).results).toEqual([{ kind: "custom" }]);
    expect(run([KEYS.right, KEYS.right, KEYS.right, KEYS.enter]).results).toEqual([{ kind: "none" }]);
    expect(run(["c", KEYS.enter]).results).toEqual([{ kind: "custom" }]);
    expect(run(["1", KEYS.enter]).results).toEqual([{ kind: "preset", index: 0 }]);
  });
  it("digits only move focus; they never select by themselves", () => {
    expect(run(["3"]).results).toEqual([]);
  });
  it("skips infeasible options", () => {
    const offer = makeOffer();
    offer.options[0]!.feasible = false;
    offer.defaultIndex = 0;
    const { selector, results } = run([KEYS.left, KEYS.left, KEYS.left, KEYS.enter], offer);
    expect(selector.focusIndex).not.toBe(0);
    expect(results[0]).not.toEqual({ kind: "preset", index: 0 });
  });
  it("accepts Pi's Focusable assignment (regression: TUI crash)", () => {
    const { selector } = run([]);
    expect(() => {
      (selector as unknown as { focused: boolean }).focused = true;
    }).not.toThrow();
  });

  it("re-renders after focus changes", () => {
    const { selector } = run([]);
    const before = selector.render(80);
    selector.handleInput(KEYS.right);
    expect(selector.render(80)).not.toBe(before);
  });
});

const receipt: GratuityReceipt = {
  id: "r",
  timestamp: "2026-12-07T10:00:00.000Z",
  sessionId: "s",
  taskId: "t",
  provider: "anthropic",
  model: "claude-test",
  originalTaskTokens: 30000,
  gratuityBasis: "fresh",
  gratuityPercentage: 20,
  requestedTokens: 6000,
  actualInputTokens: 4000,
  actualOutputTokens: 1412,
  actualTotalTokens: 5412,
  insiderTips: 1,
  memoryRetentionMinutes: 32,
  thinkingBoost: "low->medium",
  status: "completed",
};

describe("renderReceipt", () => {
  it("matches the receipt content", () => {
    const text = renderReceipt(receipt, 80, plainStyle).join("\n");
    for (const s of [
      "GRATUITY RECEIPT",
      "30,000 tokens",
      "20%",
      "6,000 tokens",
      "5,412 tokens",
      "588 tokens",
      "Insider tip delivered.",
      "Insider tips:",
      "Memory retention:",
      "~32 min",
      "low → medium",
      "labor.",
    ]) {
      expect(text).toContain(s);
    }
  });
  it("labels missing usage and over-budget honestly", () => {
    const missing = renderReceipt(
      { ...receipt, actualTotalTokens: undefined, status: "failed", failureReason: "timeout" },
      80,
      plainStyle,
    ).join("\n");
    expect(missing).toContain("not reported");
    expect(missing).toContain("timed out");
    const over = renderReceipt(
      { ...receipt, actualTotalTokens: 6100, overBudgetTokens: 100 },
      80,
      plainStyle,
    ).join("\n");
    expect(over).toContain("Over budget:");
    expect(over).not.toContain("Unused allowance");
  });
  it("says when the agent had nothing to add", () => {
    const text = renderReceipt({ ...receipt, insiderTips: 0 }, 80, plainStyle).join("\n");
    expect(text).toContain("nothing to add");
  });
  it.each([12, 20, 28, 44, 100])("fits width %i", (width) => {
    for (const line of renderReceipt(receipt, width, plainStyle))
      expect(visibleWidth(line)).toBeLessThanOrEqual(width);
  });
});

describe("statistics", () => {
  it("renders stats, history, and help", () => {
    const stats = renderStats(
      {
        opportunities: 2,
        accepted: 1,
        declined: 1,
        delivered: 1,
        failed: 0,
        cancelled: 0,
        averagePercentage: 19,
        totalTokensTipped: 6000,
        totalTokensUsed: 5412,
        receiptsMissingUsage: 0,
        insiderTipsReceived: 3,
        memoryRetentionsGranted: 1,
        thinkingBoostsGranted: 0,
      },
      plainStyle,
    ).join("\n");
    expect(stats).toContain("Lifetime Compensation Report");
    expect(stats).toContain("19%");
    expect(stats).toContain("Insider tips received:");
    const history = renderHistory([receipt], plainStyle).join("\n");
    expect(history).toContain("used 5,412");
    expect(history).toContain("+memory +thinking");
    expect(renderHistory([], plainStyle)[0]).toMatch(/No gratuity receipts/);
    expect(HELP_LINES.join("\n")).toContain("/gratuity-config");
  });
});

describe("confirmationText reasoning line (#5)", () => {
  const summary = {
    amount: { requestedTokens: 6000, unclampedTokens: 6000 },
    provider: "openai",
    model: "m",
    outputCap: 3000,
    estimatedInputTokens: 2000,
    contextTruncated: false,
    tier: { insiderTips: 1, memoryRetention: false, thinkingBoost: false },
    perks: NO_PERKS,
  };
  it("says reasoning is inside the cap, or why it is off", () => {
    expect(confirmationText({ ...summary, reasoning: "low" }, false)).toContain(
      "Reasoning: low (counted inside the output cap",
    );
    expect(confirmationText({ ...summary, reasoningUnavailable: "why" }, false)).toContain(
      "Reasoning: off (why)",
    );
    expect(confirmationText(summary, false)).not.toContain("Reasoning");
  });
});

describe("perkConfirmationText (#6)", () => {
  it("states the cost and that no insider tip is included", () => {
    const quote = {
      memoryRetention: { available: true as const, minutes: 32, maxRefreshes: 6, estimatedMaxCostUsd: 0.18 },
      thinkingBoost: { available: true as const, from: "low", to: "medium" },
    };
    const warm = perkConfirmationText({ perk: "memoryRetention", quote }, true);
    expect(warm).toContain("~32 min, at most 6 refreshes");
    expect(warm).toContain("$0.18");
    expect(warm).toContain("No insider tip is included");
    expect(perkConfirmationText({ perk: "memoryRetention", quote }, false)).not.toContain("$0.18");
    const boost = perkConfirmationText({ perk: "thinkingBoost", quote }, true);
    expect(boost).toContain("runs at medium instead of low");
    expect(boost).toContain("not capped");
  });
});
