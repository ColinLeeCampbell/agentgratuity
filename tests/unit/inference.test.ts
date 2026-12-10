import type { Api, Model } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import {
  BUDGET_ENFORCEABLE_APIS,
  REASONING_MIN_OUTPUT_TOKENS,
  REASONING_WITHIN_CAP_APIS,
  checkBudgetSupport,
  insiderTipReasoning,
  resolveReviewTarget,
} from "../../src/adapters/pi/inference.ts";

const model = (over: Partial<Model<Api>> = {}): Model<Api> =>
  ({
    id: "m",
    name: "m",
    api: "anthropic-messages",
    provider: "p",
    baseUrl: "http://x",
    input: ["text"],
    cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
    reasoning: false,
    contextWindow: 100000,
    maxTokens: 4096,
    ...over,
  }) as Model<Api>;

describe("checkBudgetSupport", () => {
  it.each([...BUDGET_ENFORCEABLE_APIS])("supports %s", (api) => {
    expect(checkBudgetSupport(model({ api })).ok).toBe(true);
  });
  it("rejects APIs that cannot be verified to cap output", () => {
    expect(checkBudgetSupport(model({ api: "pi-messages" })).ok).toBe(false);
    expect(checkBudgetSupport(model({ api: "my-custom-api" })).ok).toBe(false);
  });
  it("rejects responses models configured without output caps", () => {
    const m = model({ api: "openai-responses", compat: { supportsMaxOutputTokens: false } as never });
    expect(checkBudgetSupport(m).ok).toBe(false);
  });
  it("rejects models without declared limits", () => {
    expect(checkBudgetSupport(model({ maxTokens: 0 })).ok).toBe(false);
  });
});

describe("resolveReviewTarget", () => {
  const registry = (auth: boolean) =>
    ({
      hasConfiguredAuth: () => auth,
      streamSimple: () => {
        throw new Error("unused");
      },
    }) as never;
  it("requires a model and credentials", () => {
    expect(resolveReviewTarget({ model: undefined, modelRegistry: registry(true) })).toMatchObject({
      ok: false,
    });
    expect(resolveReviewTarget({ model: model(), modelRegistry: registry(false) })).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/credentials/),
    });
    expect(resolveReviewTarget({ model: model(), modelRegistry: registry(true) })).toMatchObject({
      ok: true,
      provider: "p",
      model: "m",
    });
  });
});

describe("insider-tip reasoning (#5)", () => {
  const thinker = (api: string) => model({ api, reasoning: true });

  it("is off unless configured", () => {
    expect(insiderTipReasoning(thinker("openai-responses"), "off")).toEqual({});
  });

  it.each([...REASONING_WITHIN_CAP_APIS])("is sent on %s, where the cap includes reasoning", (api) => {
    expect(insiderTipReasoning(thinker(api), "low")).toEqual({ level: "low" });
  });

  it.each(["anthropic-messages", "bedrock-converse-stream", "google-generative-ai", "openai-completions"])(
    "stays off on %s and says why",
    (api) => {
      const r = insiderTipReasoning(thinker(api), "high");
      expect(r.level).toBeUndefined();
      expect("unavailable" in r && r.unavailable).toMatch(/on top of the output cap/);
    },
  );

  it("stays off for models that do not think", () => {
    const r = insiderTipReasoning(model({ api: "openai-responses" }), "low");
    expect("unavailable" in r && r.unavailable).toMatch(/does not think/);
  });

  it("raises the minimum output and passes the level to the request", async () => {
    const calls: Record<string, unknown>[] = [];
    const registry = {
      hasConfiguredAuth: () => true,
      streamSimple: (_m: unknown, _c: unknown, options: Record<string, unknown>) => {
        calls.push(options);
        return {
          result: async () => ({ content: [], usage: undefined, stopReason: "stop" }),
        };
      },
    } as never;
    const target = resolveReviewTarget(
      { model: thinker("openai-responses"), modelRegistry: registry },
      "medium",
    );
    expect(target).toMatchObject({ ok: true, reasoning: "medium" });
    if (!target.ok) throw new Error("unreachable");
    expect(target.budgetModel.minOutputTokens).toBe(REASONING_MIN_OUTPUT_TOKENS);
    await target.port.complete({
      systemPrompt: "s",
      userPrompt: "u",
      maxTokens: 2000,
      timeoutMs: 1000,
      signal: new AbortController().signal,
    });
    expect(calls[0]).toMatchObject({ maxTokens: 2000, reasoning: "medium" });

    const anthropic = resolveReviewTarget(
      { model: thinker("anthropic-messages"), modelRegistry: registry },
      "medium",
    );
    expect(anthropic).toMatchObject({ ok: true, reasoningUnavailable: expect.stringMatching(/on top/) });
    if (!anthropic.ok) throw new Error("unreachable");
    expect(anthropic.budgetModel.minOutputTokens).toBeUndefined();
    await anthropic.port.complete({
      systemPrompt: "s",
      userPrompt: "u",
      maxTokens: 2000,
      timeoutMs: 1000,
      signal: new AbortController().signal,
    });
    expect(calls[1]).not.toHaveProperty("reasoning");
  });
});
