import type { TipOffer } from "../../src/controller.ts";
import { calculateGratuity } from "../../src/core/gratuity.ts";
import { NO_PERKS, tierFor } from "../../src/core/perks.ts";
import { DEFAULT_CONFIG } from "../../src/storage/config.ts";
import type { CompletedTask } from "../../src/core/types.ts";

export function makeTask(overrides: Partial<CompletedTask> = {}): CompletedTask {
  return {
    taskId: "s:e1",
    sessionId: "s",
    usage: {
      input: 24800,
      output: 5200,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
      total: 30000,
      records: 3,
      recordsMissingUsage: 0,
      models: ["anthropic/m"],
    },
    userOriginated: true,
    failed: false,
    completedAt: 0,
    ...overrides,
  };
}

export function makeOffer(overrides: Partial<TipOffer> = {}): TipOffer {
  const limits = { minGratuityTokens: 256, maxGratuityTokens: 16000 };
  return {
    task: makeTask(),
    basis: "fresh",
    basisTokens: 30000,
    options: [18, 20, 25].map((percent) => ({
      percent,
      amount: calculateGratuity(30000, { kind: "percent", percent }, limits)!,
      feasible: true,
      estimatedMaxCostUsd: 0.05,
      tier: tierFor(percent, DEFAULT_CONFIG.perks),
    })),
    defaultIndex: 1,
    provider: "anthropic",
    model: "claude-test",
    costUnknown: false,
    showEstimatedCost: true,
    perks: NO_PERKS,
    ...overrides,
  };
}
