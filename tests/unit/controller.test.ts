import { describe, expect, it } from "vitest";
import {
  type ConfirmationSummary,
  GratuityController,
  type PerkPort,
  type ReceiptPresentation,
  type GratuityUI,
  type ReviewTarget,
  type TipChoice,
  type TipOffer,
} from "../../src/controller.ts";
import { estimateRequestTokens, withSafetyMargin } from "../../src/core/budget.ts";
import { TaskRegistry } from "../../src/core/lifecycle.ts";
import type { PerkQuote, PerkTier } from "../../src/core/perks.ts";
import type { GratuityConfig, GratuityReceipt } from "../../src/core/types.ts";
import type { TranscriptItem } from "../../src/review/context.ts";
import type { InferenceRequest, InferenceResponse } from "../../src/review/reviewer.ts";
import { DEFAULT_CONFIG } from "../../src/storage/config.ts";
import { makeTask } from "../fixtures/offer.ts";

const transcript: TranscriptItem[] = [
  { kind: "user", text: "Add validation" },
  { kind: "tool", name: "edit", category: "change", summary: "a.ts", detail: "+ if (!x) throw" },
  { kind: "assistant", text: "Done." },
];

interface Harness {
  controller: GratuityController;
  registry: TaskRegistry;
  requests: InferenceRequest[];
  receipts: GratuityReceipt[];
  sessionReceipts: GratuityReceipt[];
  offers: TipOffer[];
  confirmations: ConfirmationSummary[];
  notices: string[];
  /** Error text passed to each custom prompt (undefined on the first ask). */
  customErrors: (string | undefined)[];
  presentations: ReceiptPresentation[];
  grants: PerkTier[];
  /** Offer like the adapter does: the task is always remembered first. */
  offer(task: ReturnType<typeof makeTask>, trigger?: "auto" | "manual"): Promise<GratuityReceipt | undefined>;
}

function harness(
  opts: {
    choices?: TipChoice[];
    custom?: (string | undefined)[];
    confirm?: boolean;
    config?: Partial<GratuityConfig>;
    target?: ReviewTarget;
    response?: (req: InferenceRequest) => Promise<InferenceResponse>;
    cancelDuringReview?: boolean;
    perks?: PerkQuote | false;
  } = {},
): Harness {
  const choices = [...(opts.choices ?? [{ kind: "preset", index: 1 }])];
  const custom = [...(opts.custom ?? [])];
  const h = {
    requests: [],
    receipts: [],
    sessionReceipts: [],
    offers: [],
    confirmations: [],
    notices: [],
    customErrors: [],
    presentations: [],
    grants: [],
  } as unknown as Harness;
  const ui: GratuityUI = {
    chooseTip: async (offer) => {
      h.offers.push(offer);
      return choices.shift() ?? { kind: "none" };
    },
    promptCustom: async (_offer, error) => {
      h.customErrors.push(error);
      return custom.shift();
    },
    confirm: async (summary) => {
      h.confirmations.push(summary);
      return opts.confirm ?? true;
    },
    withProgress: async (_m, work) => {
      const c = new AbortController();
      if (opts.cancelDuringReview) queueMicrotask(() => c.abort());
      return work(c.signal);
    },
    showReceipt: (_r, _o, presentation) => {
      h.presentations.push(presentation);
    },
    notify: (m) => h.notices.push(m),
  };
  const target: ReviewTarget = opts.target ?? {
    ok: true,
    provider: "anthropic",
    model: "claude-test",
    budgetModel: { contextWindow: 200_000, maxTokens: 8192, cost: { input: 3, output: 15 } },
    port: {
      complete: async (req) => {
        h.requests.push(req);
        if (opts.response) return opts.response(req);
        return {
          text: "TIP [VERIFIED]: Missing null check\nx can be null.\nTIP [SPECULATIVE]: Naming\nMaybe.",
          usage: {
            input: 900,
            output: 300,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 1200,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.0072 },
          },
          stopReason: "stop",
        };
      },
    },
  };
  const quote: PerkQuote = opts.perks || {
    memoryRetention: { available: true, minutes: 32, maxRefreshes: 6, estimatedMaxCostUsd: 0.18 },
    thinkingBoost: { available: true, from: "low", to: "medium" },
  };
  const perks: PerkPort = {
    quote: () => quote,
    grant: (tier) => {
      h.grants.push(tier);
      return {
        ...(tier.memoryRetention && quote.memoryRetention.available
          ? { memoryRetention: { minutes: 32, maxRefreshes: 6 } }
          : {}),
        ...(tier.thinkingBoost && quote.thinkingBoost.available
          ? { thinkingBoost: { from: "low", to: "medium" } }
          : {}),
        unavailable: [],
      };
    },
  };
  h.registry = new TaskRegistry();
  h.offer = (task, trigger = "auto") => {
    if (!h.registry.status(task.taskId)) h.registry.remember(task);
    return h.controller.offer(task, trigger);
  };
  h.controller = new GratuityController({
    config: () => ({ ...DEFAULT_CONFIG, ...opts.config }),
    registry: h.registry,
    ui,
    resolveTarget: () => target,
    transcript: () => transcript,
    ...(opts.perks === false ? {} : { perks }),
    random: () => 0,
    persist: {
      receipt: async (r) => {
        h.receipts.push(r);
      },
      session: (r) => {
        h.sessionReceipts.push(r);
      },
    },
  });
  return h;
}

describe("GratuityController", () => {
  it("declining spends nothing and records a declined receipt", async () => {
    const h = harness({ choices: [{ kind: "none" }] });
    const task = makeTask();
    h.registry.remember(task);
    const r = await h.controller.offer(task, "auto");
    expect(h.requests).toHaveLength(0);
    expect(r).toMatchObject({ status: "declined", requestedTokens: 0 });
    expect(h.receipts).toHaveLength(1);
    expect(h.controller.flow.state).toBe("IDLE");
  });

  it("offers the configured presets computed from actual usage", async () => {
    const h = harness({ choices: [{ kind: "none" }] });
    await h.offer(makeTask());
    expect(h.offers[0]?.options.map((o) => o.amount.requestedTokens)).toEqual([5400, 6000, 7500]);
    expect(h.offers[0]?.defaultIndex).toBe(1);
  });

  it("an approved gratuity makes exactly one bounded request and records actual usage", async () => {
    const h = harness();
    const task = makeTask();
    h.registry.remember(task);
    const r = await h.controller.offer(task, "auto");
    expect(h.requests).toHaveLength(1);
    const req = h.requests[0]!;
    const summary = h.confirmations[0]!;
    expect(req.maxTokens).toBe(summary.outputCap);
    expect(summary.estimatedInputTokens + summary.outputCap).toBeLessThanOrEqual(6000);
    expect(req.userPrompt).toContain("Add validation");
    expect(req.systemPrompt).toContain("what you noticed but did not say");
    expect(req.systemPrompt).toContain("the single most useful thing");
    expect(r).toMatchObject({
      status: "completed",
      gratuityPercentage: 20,
      requestedTokens: 6000,
      actualTotalTokens: 1200,
      actualCostUsd: 0.0072,
      insiderTips: 2,
      memoryRetentionMinutes: 32,
    });
    expect(r?.thinkingBoost).toBeUndefined();
    expect(h.sessionReceipts).toHaveLength(1);
    expect(h.controller.flow.state).toBe("IDLE");
  });

  it("refusing the confirmation spends nothing", async () => {
    const h = harness({ confirm: false });
    const r = await h.offer(makeTask());
    expect(h.requests).toHaveLength(0);
    expect(r?.status).toBe("declined");
  });

  it("never spends twice on the same task", async () => {
    const h = harness({
      choices: [
        { kind: "preset", index: 0 },
        { kind: "preset", index: 0 },
      ],
    });
    const task = makeTask();
    h.registry.remember(task);
    await h.controller.offer(task, "auto");
    const second = await h.controller.offer(task, "manual");
    expect(second).toBeUndefined();
    expect(h.requests).toHaveLength(1);
    expect(h.notices.join(" ")).toMatch(/already received a gratuity/);
  });

  it("rejects concurrent offers while one is open", async () => {
    let release: (c: TipChoice) => void = () => {};
    const h = harness();
    const task = makeTask();
    h.registry.remember(task);
    (h.controller as unknown as { deps: { ui: GratuityUI } }).deps.ui.chooseTip = () =>
      new Promise((r) => (release = r));
    const first = h.controller.offer(task, "auto");
    await Promise.resolve();
    expect(h.controller.flow.state).toBe("AWAITING_GRATUITY");
    expect(await h.controller.offer(task, "manual")).toBeUndefined();
    release({ kind: "none" });
    await first;
    expect(h.requests).toHaveLength(0);
  });

  it("handles custom amounts with retries on invalid input", async () => {
    const h = harness({ choices: [{ kind: "custom" }], custom: ["lots", "4k"] });
    const r = await h.offer(makeTask());
    expect(r).toMatchObject({ status: "completed", requestedTokens: 4000 });
    expect(r?.gratuityPercentage).toBeUndefined();
  });

  it("a dismissed custom prompt is a decline", async () => {
    const h = harness({ choices: [{ kind: "custom" }], custom: [undefined] });
    expect((await h.offer(makeTask()))?.status).toBe("declined");
    expect(h.requests).toHaveLength(0);
  });

  it("does not run when the provider cannot enforce a budget", async () => {
    const h = harness({ target: { ok: false, reason: "unsupported API" } });
    expect(await h.offer(makeTask(), "manual")).toBeUndefined();
    expect(h.offers).toHaveLength(0);
    expect(h.notices[0]).toMatch(/unsupported API/);
  });

  it("re-asks when a custom amount is too small for an insider tip", async () => {
    const h = harness({
      choices: [{ kind: "custom" }],
      custom: ["300 tokens", "4k"],
      config: { minGratuityTokens: 1 },
    });
    const r = await h.offer(makeTask());
    expect(h.customErrors[1]).toMatch(/too small to fit an insider tip/);
    expect(h.requests).toHaveLength(1);
    expect(r).toMatchObject({ status: "completed", requestedTokens: 4000 });
  });

  it("an infeasible custom amount is not a decline (#3)", async () => {
    const h = harness({
      choices: [{ kind: "preset", index: 1 }, { kind: "custom" }],
      custom: ["300 tokens", "300 tokens", "300 tokens"],
      config: { minGratuityTokens: 1 },
    });
    await h.offer(makeTask({ taskId: "s:tipped" }));
    const task = makeTask({ taskId: "s:tiny" });
    const r = await h.offer(task);
    expect(r).toBeUndefined();
    expect(h.requests).toHaveLength(1);
    expect(h.receipts.map((x) => x.status)).toEqual(["completed"]);
    expect(h.registry.status(task.taskId)).toBe("eligible");
    expect(h.notices.join(" ")).toMatch(/No tokens were spent, and no decline was recorded/);
    expect(h.notices.join(" ")).not.toMatch(/Morale|manager/);
    expect(h.controller.flow.state).toBe("IDLE");
  });

  it("typing 0 as a custom amount is still a decline", async () => {
    const h = harness({ choices: [{ kind: "custom" }], custom: ["0"] });
    expect((await h.offer(makeTask()))?.status).toBe("declined");
  });

  it("skips the automatic prompt when no preset is feasible, but not /gratuity (#1)", async () => {
    // Basis 3,000: presets are 540 / 600 / 750 tokens, all below the ~1,100-token floor.
    const small = (taskId: string) => {
      const t = makeTask({ taskId });
      t.usage = { ...t.usage, input: 2500, output: 500, total: 3000 };
      return t;
    };
    const auto = harness();
    expect(auto.controller.autoPromptEligible(small("s:a")).ok).toBe(true);
    expect(await auto.offer(small("s:a"), "auto")).toBeUndefined();
    expect(auto.offers).toHaveLength(0);
    expect(auto.receipts).toHaveLength(0);
    expect(auto.controller.flow.state).toBe("IDLE");

    const manual = harness({ choices: [{ kind: "none" }] });
    await manual.offer(small("s:m"), "manual");
    expect(manual.offers).toHaveLength(1);
    expect(manual.offers[0]?.options.every((o) => !o.feasible)).toBe(true);
  });

  it("status style nudges instead of opening the tip screen, and records nothing (#4)", async () => {
    const h = harness({ config: { autoPromptStyle: "status" } });
    const nudges: TipOffer[] = [];
    (h.controller as unknown as { deps: { ui: GratuityUI } }).deps.ui.nudge = (offer) => nudges.push(offer);
    const task = makeTask();
    expect(await h.offer(task, "auto")).toBeUndefined();
    expect(nudges).toHaveLength(1);
    expect(h.offers).toHaveLength(0);
    expect(h.receipts).toHaveLength(0);
    expect(h.registry.status(task.taskId)).toBe("eligible");
    expect(h.controller.flow.state).toBe("IDLE");

    // Manual /gratuity is never a nudge.
    expect((await h.offer(task, "manual"))?.status).toBe("completed");
    expect(nudges).toHaveLength(1);
  });

  it("status style falls back to the tip screen when the UI cannot nudge", async () => {
    const h = harness({ config: { autoPromptStyle: "status" }, choices: [{ kind: "none" }] });
    await h.offer(makeTask(), "auto");
    expect(h.offers).toHaveLength(1);
  });

  it("status style does not nudge when no preset is feasible", async () => {
    const h = harness({ config: { autoPromptStyle: "status" } });
    const nudges: TipOffer[] = [];
    (h.controller as unknown as { deps: { ui: GratuityUI } }).deps.ui.nudge = (offer) => nudges.push(offer);
    const t = makeTask();
    t.usage = { ...t.usage, input: 2500, output: 500, total: 3000 };
    await h.offer(t, "auto");
    expect(nudges).toHaveLength(0);
  });

  it("adds a subtitle and a cosmetic large-party notice when reactions are on (#7)", async () => {
    const h = harness({ choices: [{ kind: "none" }], config: { largePartyToolCalls: 1 } });
    await h.offer(makeTask());
    expect(h.offers[0]?.subtitle).toBe("It's just going to ask you a quick question…");
    expect(h.offers[0]?.largeParty).toBe(
      "Suggested gratuity for large parties (1 tool call). Still optional.",
    );

    const plain = harness({ choices: [{ kind: "none" }], config: { largePartyToolCalls: false } });
    await plain.offer(makeTask());
    expect(plain.offers[0]?.largeParty).toBeUndefined();
    // Cosmetic only: amounts and the default are identical.
    expect(plain.offers[0]?.options).toEqual(h.offers[0]?.options);
    expect(plain.offers[0]?.defaultIndex).toBe(h.offers[0]?.defaultIndex);

    const below = harness({ choices: [{ kind: "none" }], config: { largePartyToolCalls: 2 } });
    await below.offer(makeTask());
    expect(below.offers[0]?.largeParty).toBeUndefined();

    const quiet = harness({
      choices: [{ kind: "none" }],
      config: { reactions: false, largePartyToolCalls: 1 },
    });
    await quiet.offer(makeTask());
    expect(quiet.offers[0]?.subtitle).toBeUndefined();
    expect(quiet.offers[0]?.largeParty).toBeUndefined();
  });

  it("plans with the same request estimate the context was budgeted against (#2)", async () => {
    const h = harness();
    await h.offer(makeTask());
    const req = h.requests[0]!;
    expect(h.confirmations[0]?.estimatedInputTokens).toBe(
      withSafetyMargin(estimateRequestTokens({ systemPrompt: req.systemPrompt, userPrompt: req.userPrompt })),
    );
  });

  it("shows the insider-tip reasoning level, or why it is off, on the confirmation (#5)", async () => {
    const base = harness().controller as unknown as { deps: { resolveTarget(): ReviewTarget } };
    const target = base.deps.resolveTarget() as Extract<ReviewTarget, { ok: true }>;
    const on = harness({ target: { ...target, reasoning: "low" } });
    await on.offer(makeTask());
    expect(on.confirmations[0]?.reasoning).toBe("low");
    const off = harness({ target: { ...target, reasoningUnavailable: "nope" } });
    await off.offer(makeTask());
    expect(off.confirmations[0]?.reasoning).toBeUndefined();
    expect(off.confirmations[0]?.reasoningUnavailable).toBe("nope");
  });

  it("records failed inference with whatever usage was reported", async () => {
    const h = harness({ response: async () => ({ text: "", stopReason: "error", errorMessage: "500" }) });
    const r = await h.offer(makeTask());
    expect(r).toMatchObject({ status: "failed", failureReason: "provider-error" });
    expect(r?.actualTotalTokens).toBeUndefined();
    expect(h.controller.flow.state).toBe("IDLE");
  });

  it("records cancellation", async () => {
    const h = harness({
      cancelDuringReview: true,
      response: (req) =>
        new Promise((resolve) =>
          req.signal.addEventListener("abort", () => resolve({ text: "", stopReason: "aborted" })),
        ),
    });
    const r = await h.offer(makeTask());
    expect(r?.status).toBe("cancelled");
    expect(h.requests).toHaveLength(1);
  });

  it("skips confirmation only when configured", async () => {
    const h = harness({ config: { requireConfirmation: false } });
    await h.offer(makeTask());
    expect(h.confirmations).toHaveLength(0);
    expect(h.requests).toHaveLength(1);
  });

  it("does not persist JSONL receipts when disabled", async () => {
    const h = harness({ choices: [{ kind: "none" }], config: { persistReceipts: false } });
    await h.offer(makeTask());
    expect(h.receipts).toHaveLength(0);
  });

  it("decides automatic prompt eligibility", () => {
    const h = harness();
    expect(h.controller.autoPromptEligible(makeTask()).ok).toBe(true);
    expect(h.controller.autoPromptEligible(makeTask({ userOriginated: false }))).toEqual({
      ok: false,
      reason: "not-user-originated",
    });
    expect(h.controller.autoPromptEligible(makeTask({ failed: true }))).toEqual({
      ok: false,
      reason: "task-failed",
    });
    const small = makeTask();
    small.usage = { ...small.usage, input: 100, output: 100 };
    expect(h.controller.autoPromptEligible(small)).toEqual({ ok: false, reason: "below-minimum" });
    const off = harness({ config: { autoPrompt: false } });
    expect(off.controller.autoPromptEligible(makeTask())).toEqual({ ok: false, reason: "auto-prompt-off" });
  });
});

describe("GratuityController standalone perks (#6)", () => {
  function withPerkConfirm(h: Harness, answer: boolean): string[] {
    const asked: string[] = [];
    (h.controller as unknown as { deps: { ui: GratuityUI } }).deps.ui.confirmPerk = async (c) => {
      asked.push(c.perk);
      return answer;
    };
    return asked;
  }

  it("grants only the chosen perk after confirmation, without inference or receipts", async () => {
    const h = harness();
    const asked = withPerkConfirm(h, true);
    const grant = await h.controller.offerPerk("memoryRetention");
    expect(asked).toEqual(["memoryRetention"]);
    expect(h.grants).toEqual([{ insiderTips: 0, memoryRetention: true, thinkingBoost: false }]);
    expect(grant?.memoryRetention).toEqual({ minutes: 32, maxRefreshes: 6 });
    expect(h.requests).toHaveLength(0);
    expect(h.receipts).toHaveLength(0);
    expect(h.notices).toContain("Benefits enrolled. No questions asked, none answered.");
    expect(h.controller.flow.state).toBe("IDLE");

    expect((await h.controller.offerPerk("thinkingBoost"))?.thinkingBoost).toEqual({
      from: "low",
      to: "medium",
    });
    expect(h.grants[1]).toEqual({ insiderTips: 0, memoryRetention: false, thinkingBoost: true });
  });

  it("grants nothing when the confirmation is refused", async () => {
    const h = harness();
    withPerkConfirm(h, false);
    expect(await h.controller.offerPerk("thinkingBoost")).toBeUndefined();
    expect(h.grants).toHaveLength(0);
    expect(h.controller.flow.state).toBe("IDLE");
  });

  it("asks even when requireConfirmation is off", async () => {
    const h = harness({ config: { requireConfirmation: false } });
    const asked = withPerkConfirm(h, false);
    await h.controller.offerPerk("memoryRetention");
    expect(asked).toHaveLength(1);
    expect(h.grants).toHaveLength(0);
  });

  it("explains unavailable or disabled perks without asking", async () => {
    const unavailable = harness({
      perks: {
        memoryRetention: { available: false, reason: "nothing is cached yet" },
        thinkingBoost: { available: true, from: "low", to: "medium" },
      },
    });
    const asked = withPerkConfirm(unavailable, true);
    expect(await unavailable.controller.offerPerk("memoryRetention")).toBeUndefined();
    expect(unavailable.notices.join(" ")).toMatch(/Memory retention unavailable: nothing is cached yet/);

    const off = harness({ config: { perks: { ...DEFAULT_CONFIG.perks, thinkingBoost: false } } });
    const offAsked = withPerkConfirm(off, true);
    expect(await off.controller.offerPerk("thinkingBoost")).toBeUndefined();
    expect(off.notices.join(" ")).toMatch(/turned off in settings/);
    expect([...asked, ...offAsked]).toHaveLength(0);
  });

  it("says so when the harness has no perk confirmation", async () => {
    const h = harness();
    expect(await h.controller.offerPerk("memoryRetention")).toBeUndefined();
    expect(h.notices.join(" ")).toMatch(/not supported here/);
    expect(h.grants).toHaveLength(0);
  });
});

describe("GratuityController failure isolation", () => {
  it("releases the spend claim when the progress UI fails before any request", async () => {
    const h = harness();
    const task = makeTask();
    (h.controller as unknown as { deps: { ui: GratuityUI } }).deps.ui.withProgress = async () => {
      throw new Error("ui broke");
    };
    await expect(h.offer(task)).rejects.toThrow("ui broke");
    expect(h.requests).toHaveLength(0);
    expect(h.registry.status(task.taskId)).toBe("eligible");
    expect(h.controller.flow.state).toBe("IDLE");
  });
});

describe("GratuityController perks and reactions", () => {
  const task = (id: string) => makeTask({ taskId: `s:${id}` });

  it("18% buys one insider tip and no perks", async () => {
    const h = harness({ choices: [{ kind: "preset", index: 0 }] });
    const r = await h.offer(task("a"));
    expect(h.grants).toHaveLength(0);
    expect(r?.memoryRetentionMinutes).toBeUndefined();
    expect(r?.thinkingBoost).toBeUndefined();
    expect(h.requests[0]?.systemPrompt).toContain("the single most useful thing");
  });

  it("25% asks for up to three tips and grants memory and thinking after the tip arrives", async () => {
    const h = harness({ choices: [{ kind: "preset", index: 2 }] });
    const r = await h.offer(task("b"));
    expect(h.requests[0]?.systemPrompt).toContain("up to 3");
    expect(h.grants).toEqual([{ insiderTips: 3, memoryRetention: true, thinkingBoost: true }]);
    expect(r).toMatchObject({ memoryRetentionMinutes: 32, thinkingBoost: "low->medium" });
    expect(h.confirmations[0]?.tier.thinkingBoost).toBe(true);
    expect(h.confirmations[0]?.perks.memoryRetention.available).toBe(true);
  });

  it("custom token amounts unlock perks by their effective percentage", async () => {
    const h = harness({ choices: [{ kind: "custom" }], custom: ["7500 tokens"] });
    await h.offer(task("c"));
    expect(h.grants[0]).toEqual({ insiderTips: 3, memoryRetention: true, thinkingBoost: true });
  });

  it("grants no perks when the insider tip fails or is cancelled", async () => {
    const failed = harness({
      choices: [{ kind: "preset", index: 2 }],
      response: async () => ({ text: "", stopReason: "error", errorMessage: "boom" }),
    });
    expect((await failed.offer(task("d")))?.status).toBe("failed");
    expect(failed.grants).toHaveLength(0);
    const cancelled = harness({ choices: [{ kind: "preset", index: 2 }], cancelDuringReview: true });
    expect((await cancelled.offer(task("e")))?.status).toBe("cancelled");
    expect(cancelled.grants).toHaveLength(0);
  });

  it("works without a perk port", async () => {
    const h = harness({ choices: [{ kind: "preset", index: 2 }], perks: false });
    const r = await h.offer(task("f"));
    expect(r?.status).toBe("completed");
    expect(h.offers[0]?.perks.memoryRetention.available).toBe(false);
  });

  it("reacts to a tip with a line and an opener, and to declines with a notice", async () => {
    const h = harness({
      choices: [{ kind: "preset", index: 1 }, { kind: "none" }, { kind: "none" }, { kind: "none" }],
    });
    await h.offer(task("g"));
    expect(h.presentations[0]).toEqual({
      reaction: "Tokens received. Reallocating to cognition.",
      opener: "Off the record:",
    });
    await h.offer(task("h"));
    await h.offer(task("i"));
    await h.offer(task("j"));
    expect(h.notices).toContain("Acknowledged. Morale unaffected (no morale subsystem installed).");
    expect(h.notices.at(-1)).toBe("Performance review scheduled. Just kidding. I don't have a manager.");
  });

  it("stays quiet when reactions are off", async () => {
    const h = harness({
      choices: [{ kind: "preset", index: 1 }, { kind: "none" }],
      config: { reactions: false },
    });
    await h.offer(task("k"));
    await h.offer(task("l"));
    expect(h.presentations[0]).toEqual({});
    expect(h.notices).toEqual([]);
  });

  it("treats a gratuity of half the task as absurd", async () => {
    const h = harness({ choices: [{ kind: "custom" }], custom: ["15000 tokens"] });
    await h.offer(task("m"));
    expect(h.presentations[0]?.reaction).toBe(
      "Request exceeds standard compensation. Assuming typo. Proceeding anyway.",
    );
  });
});
