/**
 * OPT-IN manual test that spends REAL tokens on your configured provider.
 *
 *   AGENTGRATUITY_LIVE=1 AGENTGRATUITY_LIVE_PROVIDER=anthropic AGENTGRATUITY_LIVE_MODEL=<model-id> npm run test:live
 *
 * Uses your normal Pi credentials (~/.pi/agent/auth.json or provider env vars). Makes exactly
 * one review request capped at 2,000 tokens. Never runs in CI: it is skipped unless
 * AGENTGRATUITY_LIVE=1 is set, and CI never sets it.
 */
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { GratuityController } from "../../src/controller.ts";
import { resolveReviewTarget } from "../../src/adapters/pi/inference.ts";
import { TaskRegistry } from "../../src/core/lifecycle.ts";
import { DEFAULT_CONFIG } from "../../src/storage/config.ts";
import { makeTask } from "../fixtures/offer.ts";

const live = process.env.AGENTGRATUITY_LIVE === "1" && !process.env.CI;

describe.skipIf(!live)("live review (spends real tokens)", () => {
  it("runs one bounded review and reports actual usage", async () => {
    const provider = process.env.AGENTGRATUITY_LIVE_PROVIDER ?? "anthropic";
    const modelId = process.env.AGENTGRATUITY_LIVE_MODEL;
    if (!modelId) throw new Error("Set AGENTGRATUITY_LIVE_MODEL");
    // Use the real agent directory for credentials (vitest.config points PI_CODING_AGENT_DIR elsewhere).
    const agentDir = process.env.AGENTGRATUITY_LIVE_AGENT_DIR ?? join(process.env.HOME ?? "", ".pi", "agent");
    const runtime = await ModelRuntime.create({
      authPath: join(agentDir, "auth.json"),
      modelsPath: join(agentDir, "models.json"),
    });
    const model = runtime.getModel(provider, modelId);
    if (!model) throw new Error(`Model ${provider}/${modelId} not found`);
    const { ModelRegistry } = await import("@earendil-works/pi-coding-agent");
    const target = resolveReviewTarget({ model, modelRegistry: new ModelRegistry(runtime) });
    expect(target.ok).toBe(true);

    const registry = new TaskRegistry();
    const task = makeTask();
    registry.remember(task);
    const controller = new GratuityController({
      config: () => ({ ...DEFAULT_CONFIG, maxGratuityTokens: 2000 }),
      registry,
      resolveTarget: () => target,
      transcript: () => [
        { kind: "user", text: "Write a function that returns the average of an array of numbers." },
        {
          kind: "tool",
          name: "write",
          category: "change",
          summary: "avg.ts",
          detail: "export const avg = (xs: number[]) => xs.reduce((a, b) => a + b) / xs.length;",
        },
        { kind: "assistant", text: "Added avg() in avg.ts." },
      ],
      ui: {
        chooseTip: async () => ({ kind: "preset", index: 2 }),
        promptCustom: async () => undefined,
        confirm: async () => true,
        withProgress: (_m, work) => work(new AbortController().signal),
        showReceipt: (r, o) => console.log(JSON.stringify(r, null, 2), "\n", o?.text),
        notify: (m) => console.log(m),
      },
      persist: { receipt: async () => {}, session: () => {} },
    });
    const receipt = await controller.offer(task, "manual");
    expect(receipt?.status).toBe("completed");
    expect(receipt?.actualTotalTokens).toBeGreaterThan(0);
  }, 180_000);
});
