import type { Api, Model } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import {
  BUDGET_ENFORCEABLE_APIS,
  checkBudgetSupport,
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
